//! Streaming JSONL metadata. Record payloads remain file-backed and are parsed only while in use.
use std::collections::HashMap;
use std::sync::{Mutex, RwLock};

use crate::budget::{OverBudget, Reservation};
use crate::doc::{DocError, Document};
use crate::json::{self, Child, JsonIndex, Kind, Span};
use crate::store::{ByteStore, StoreError, cancelled};
use crate::transcript::Observed;

#[cfg(test)]
thread_local! {
    /// Runs once in `Index::build_reserved`, after its first block: a test extends the document there.
    static BLOCK: std::cell::Cell<Option<Box<dyn FnOnce()>>> = const { std::cell::Cell::new(None) };
}

#[derive(Default, Clone)]
pub struct Progress {
    pub lines: u64,
    pub parsed: u64,
    pub failed: u64,
    pub blank: u64,
    pub bytes: u64,
    pub done: bool,
    pub first_failed: Option<(u64, Span)>,
    pub sample_parsed: u64,
    pub claude: u64,
    pub openai_messages: u64,
    pub openai_dataset: u64,
    pub codex: u64,
    pub error: Option<String>,
    pub table_off: Option<String>,
}

#[derive(Clone)]
pub struct Column {
    pub key: String,
    pub span: Span,
}
#[derive(Default)]
struct Columns {
    values: Vec<Column>,
    by_key: HashMap<String, usize>,
}
pub struct Index {
    pub progress: RwLock<Progress>,
    columns: Mutex<Columns>,
    charge: Mutex<Reservation>,
    encoding: &'static encoding_rs::Encoding,
    pub transcript: Mutex<crate::transcript::Graph>,
    resume: Mutex<Resume>,
}
/// Live tail (Z95): the first record a scan hasn't finished, where the next one picks up. When that record was the
/// file's last and had no newline yet, it was counted all the same, and `tail` is the index as it was before it: the
/// next scan returns there before it reads the record again. Its copy of the counters is paid for by the index's own
/// charge (`with_encoding`).
#[derive(Default)]
struct Resume {
    from: u64,
    line: u64,
    tail: Option<Tail>,
}
struct Tail {
    progress: Progress,
    columns: usize,
    charge: u64,
}
impl Index {
    pub fn with_encoding(encoding: &'static encoding_rs::Encoding) -> Result<Self, DocError> {
        Ok(Self {
            progress: RwLock::new(Progress::default()),
            columns: Mutex::new(Columns::default()),
            charge: Mutex::new(Reservation::new(16 << 10).map_err(DocError::Memory)?),
            encoding,
            transcript: Mutex::new(crate::transcript::Graph::new()),
            resume: Mutex::default(),
        })
    }
    pub fn charged(&self) -> u64 {
        self.charge.lock().unwrap().bytes() + self.transcript.lock().unwrap().charged()
    }
    pub fn column_count(&self) -> usize {
        self.columns.lock().unwrap().values.len()
    }
    pub fn columns(&self, start: usize, count: usize) -> Vec<Column> {
        self.columns.lock().unwrap().values.iter().skip(start).take(count).cloned().collect()
    }
    fn add_column(&self, store: &ByteStore, span: Span) -> Result<(), StoreError> {
        if self.progress.read().unwrap().table_off.is_some() {
            return Ok(());
        }
        if span.end - span.start > 4096 {
            self.progress.write().unwrap().table_off =
                Some("A key exceeds the Table metadata limit; Rows keeps the full record".into());
            return Ok(());
        }
        let key = read_string_encoding(store, span, self.encoding)?;
        let mut columns = self.columns.lock().unwrap();
        if columns.by_key.contains_key(&key) {
            return Ok(());
        }
        // Two owned key strings plus amortized Vec/HashMap capacity and allocation overlap.
        if self.charge.lock().unwrap().grow(512 + 4 * key.len() as u64).is_err() {
            self.progress.write().unwrap().table_off =
                Some("The memory budget cannot hold more Table columns; Rows remains available".into());
            return Ok(());
        }
        let id = columns.values.len();
        columns.by_key.insert(key.clone(), id);
        columns.values.push(Column { key, span });
        Ok(())
    }
    /// To the document's length as the build starts (live tail, Z95): an extend while it runs adds nothing to it, and
    /// `go_on_reserved` takes it in once the build is done.
    pub fn build_reserved(&self, doc: &Document, generation: u32, _temp: Reservation) -> Result<(), DocError> {
        let complete = doc.verified(generation, |store| {
            let refused = self.scan(doc, store, false)?.is_some();
            if refused {
                self.progress.write().unwrap().error = Some("The memory budget stopped JSONL indexing".into());
            }
            Ok(!refused)
        });
        if let Ok(true) = complete {
            let schema = detected_schema(&self.progress.read().unwrap());
            self.transcript.lock().unwrap().finish(schema)?;
        } else {
            self.transcript.lock().unwrap().stop();
        }
        self.progress.write().unwrap().done = complete?;
        Ok(())
    }
    /// Live tail (Z95): a built index goes on to the document's length now, after an extend, and ends as a build of
    /// the longer file would: what a last record without its newline added is taken back, and the record is read again
    /// from its start. The transcript graph observes the records too, and waits for `refinish`. A record the budget
    /// can't scan, or the graph can't hold, stops it with `Memory`, unfrozen: what it has counted stays, and the next
    /// call picks up at that record.
    pub fn go_on_reserved(&self, doc: &Document, generation: u32, _temp: Reservation) -> Result<(), DocError> {
        if !self.progress.read().unwrap().done {
            return Err(DocError::Invalid("A JSONL index goes on only once it is built".into()));
        }
        match doc.verified(generation, |store| self.scan(doc, store, true))? {
            Some(over) => Err(DocError::Memory(over)),
            None => Ok(()),
        }
    }
    /// Live tail (Z95): the transcript graph finished again over the records continuations observed since its last
    /// finish (`Graph::refinish`), with the schema the counts detect now. No scan runs meanwhile, so the two agree; a
    /// build not done yet finishes the graph itself. Whether it did.
    pub fn refinish(&self) -> Result<bool, DocError> {
        let _resume = self.resume.lock().unwrap();
        let progress = self.progress.read().unwrap();
        if !progress.done {
            return Ok(false);
        }
        let schema = detected_schema(&progress);
        drop(progress);
        self.transcript.lock().unwrap().refinish(schema)
    }
    /// From the record the last scan stopped at to the store's length now; `Some` when the budget refused a record.
    fn scan(&self, doc: &Document, store: &ByteStore, continuing: bool) -> Result<Option<OverBudget>, StoreError> {
        // Held for the scan, across its reads: it comes before the document's locks, as `transcript` does.
        let mut resume = self.resume.lock().unwrap();
        // ponytail: a last record without its newline is read again from its start on every continuation, so a line
        // that never ends is rescanned whole each time, unbounded; resume inside the record if that bites.
        let (mut at, len) = (resume.from, store.len());
        while at < len {
            if cancelled() || doc.frozen().is_some() {
                return Err(StoreError::Cancelled);
            }
            let bytes = store.read(at, (at + 65_536).min(len))?;
            for end in memchr::memchr_iter(b'\n', &bytes).map(|i| at + i as u64 + 1) {
                let span = Span { start: resume.from, end };
                let (index, observed) = match self.parse(store, span, resume.line, continuing)? {
                    Ok(parsed) => parsed,
                    Err(over) => return Ok(Some(over)),
                };
                self.take_back(&mut resume);
                self.record(store, &index, span, resume.line, observed, false)?;
                resume.from = end;
                resume.line += 1;
            }
            at += bytes.len() as u64;
            if at < len {
                self.progress.write().unwrap().bytes = at; // the length waits for the last record, below
            }
            #[cfg(test)]
            if let Some(block) = BLOCK.take() {
                block();
            }
        }
        if resume.from < len {
            let span = Span { start: resume.from, end: len };
            let (index, observed) = match self.parse(store, span, resume.line, continuing)? {
                Ok(parsed) => parsed,
                Err(over) => return Ok(Some(over)),
            };
            self.take_back(&mut resume);
            let before = Tail {
                progress: self.progress.read().unwrap().clone(),
                columns: self.column_count(),
                charge: self.charge.lock().unwrap().bytes(),
            };
            self.record(store, &index, span, resume.line, observed, true)?;
            resume.tail = Some(before);
        }
        // `done` at the length (`describe`) only once every record is counted: one the budget refused leaves it short.
        self.progress.write().unwrap().bytes = len;
        Ok(None)
    }
    /// What the last record added while it had no newline goes, now that it's read again: the counters, the columns
    /// and their charge are as they were before it, and the graph takes back its entry (`Graph::take_back`). `done` and
    /// `bytes` stay.
    fn take_back(&self, resume: &mut Resume) {
        let Some(tail) = resume.tail.take() else { return };
        self.transcript.lock().unwrap().take_back(resume.line);
        let mut columns = self.columns.lock().unwrap();
        let Columns { values, by_key } = &mut *columns;
        if values.len() > tail.columns {
            for column in values.drain(tail.columns..) {
                by_key.remove(&column.key);
            }
            // Their capacity goes with their charge, below.
            values.shrink_to_fit();
            by_key.shrink_to_fit();
        }
        drop(columns);
        let mut charge = self.charge.lock().unwrap();
        let added = charge.bytes() - tail.charge;
        charge.shrink(added);
        drop(charge);
        let mut progress = self.progress.write().unwrap();
        *progress = Progress { done: progress.done, bytes: progress.bytes, ..tail.progress };
    }
    /// A record's scan, and its transcript entry (`Graph::prepare`); `Err` when the budget can't hold the scan. A build
    /// whose graph the budget can't hold turns the graph off, and goes on for Rows; a continuation stops at the record.
    fn parse(
        &self,
        store: &ByteStore,
        span: Span,
        line: u64,
        continuing: bool,
    ) -> Result<Result<(JsonIndex, Option<Observed>), OverBudget>, StoreError> {
        let body = content(store, span)?;
        let index = json::scan(store, body.start..body.end, false)?;
        match index.error.map(|error| error.kind) {
            Some(json::ErrorKind::Cancelled) => return Err(StoreError::Cancelled),
            Some(json::ErrorKind::Memory(over)) => return Ok(Err(over)),
            Some(_) => return Ok(Ok((index, None))),
            None => {}
        }
        // Held across the reads in `prepare`: it comes before the document's locks (`ByteStore`'s `len`).
        let observed = self.transcript.lock().unwrap().prepare(store, &index, line, span)?;
        Ok(match observed {
            Some(Observed::Refused(over)) if continuing => Err(over),
            observed => Ok((index, observed)),
        })
    }
    fn record(
        &self,
        store: &ByteStore,
        index: &JsonIndex,
        span: Span,
        line: u64,
        observed: Option<Observed>,
        tail: bool,
    ) -> Result<(), StoreError> {
        {
            let mut progress = self.progress.write().unwrap();
            progress.lines = line + 1;
            if index.error.is_some() {
                progress.failed += 1;
                progress.first_failed.get_or_insert((line, span));
                return Ok(());
            }
            if index.root.is_none() {
                progress.blank += 1;
                return Ok(());
            }
            progress.parsed += 1;
        }
        if index.root.is_some_and(|(kind, _)| kind == Kind::Object) {
            visit_members(store, index, 0, |child| {
                if let Some(key) = child.key {
                    self.add_column(store, key)?;
                }
                Ok(true)
            })?;
        }
        if self.progress.read().unwrap().sample_parsed < 200 {
            let fields = named_fields(
                store,
                index,
                0,
                &["type", "message", "uuid", "parentUuid", "messages", "role", "content", "timestamp", "payload"],
            )?;
            let value = |name: &str| {
                fields.get(name).filter(|c| c.kind == Kind::String).map(|c| read_string(store, c.value)).transpose()
            };
            let mut claude = false;
            if matches!(value("type")?.as_deref(), Some("user" | "assistant"))
                && fields.contains_key("uuid")
                && fields.contains_key("parentUuid")
                && let Some(container) =
                    fields.get("message").filter(|c| c.kind == Kind::Object).and_then(|c| c.container)
            {
                let message = named_fields(store, index, container, &["role", "content"])?;
                claude = message.contains_key("role") && message.contains_key("content");
            }
            let openai_message = value("role")?.is_some_and(|role| known_role(&role)) && fields.contains_key("content");
            let mut dataset = false;
            if let Some(container) = fields.get("messages").filter(|c| c.kind == Kind::Array).and_then(|c| c.container)
            {
                let mut count = 0;
                let mut valid = true;
                visit_members(store, index, container, |message| {
                    count += 1;
                    let Some(container) = message.container.filter(|_| message.kind == Kind::Object) else {
                        valid = false;
                        return Ok(false);
                    };
                    let fields = named_fields(store, index, container, &["role", "content"])?;
                    valid = fields
                        .get("role")
                        .filter(|c| c.kind == Kind::String)
                        .map(|c| read_string(store, c.value))
                        .transpose()?
                        .is_some_and(|role| known_role(&role))
                        && fields.contains_key("content");
                    Ok(valid)
                })?;
                dataset = count > 0 && valid;
            }
            // A Codex session's item: `{timestamp, type: "response_item", payload: {type, …}}`.
            let mut codex = false;
            if value("type")?.as_deref() == Some("response_item")
                && fields.contains_key("timestamp")
                && let Some(container) =
                    fields.get("payload").filter(|c| c.kind == Kind::Object).and_then(|c| c.container)
            {
                let payload = named_fields(store, index, container, &["type"])?;
                codex = match payload.get("type").filter(|c| c.kind == Kind::String) {
                    Some(c) => CODEX_ITEMS.contains(&read_string(store, c.value)?.as_str()),
                    None => false,
                };
            }
            let mut progress = self.progress.write().unwrap();
            progress.sample_parsed += 1;
            progress.claude += u64::from(claude);
            // A dataset line with a role and content of its own is a dataset line, once.
            progress.openai_messages += u64::from(openai_message && !dataset);
            progress.openai_dataset += u64::from(dataset);
            progress.codex += u64::from(codex);
        }
        let progress = self.progress.read().unwrap();
        let undetected = progress.sample_parsed >= 200 && detected_schema(&progress).is_none();
        drop(progress);
        let mut graph = self.transcript.lock().unwrap();
        if undetected {
            graph.reject_undetected(tail);
        } else {
            graph.commit(observed, tail);
        }
        Ok(())
    }
}

/// Brief §5.4's detection: 3 of the first 200 parsed records match a schema. Dataset lines and message lines are both
/// OpenAI chat; the more numerous names the mode. Codex comes last, so it never takes a file the other two would.
pub fn detected_schema(progress: &Progress) -> Option<&'static str> {
    if progress.claude >= 3 {
        Some("claude-code-v1")
    } else if progress.openai_dataset + progress.openai_messages >= 3 {
        Some(if progress.openai_dataset >= progress.openai_messages { "openai-dataset-v1" } else { "openai-chat-v1" })
    } else if progress.codex >= 3 {
        Some("codex-v1")
    } else {
        None
    }
}

/// A record without its line terminator, so a line cut off mid-string ends the input instead of holding a raw `\n`.
pub fn content(store: &ByteStore, span: Span) -> Result<Span, StoreError> {
    let tail = store.read(span.end.saturating_sub(2).max(span.start), span.end)?;
    let cut = match tail.as_slice() {
        [.., b'\r', b'\n'] => 2,
        [.., b'\n'] => 1,
        _ => 0,
    };
    Ok(Span { start: span.start, end: span.end - cut })
}

/// The `response_item` payload types `transcript::codex` makes turns from: the only ones that count a file as Codex.
pub const CODEX_ITEMS: [&str; 6] =
    ["message", "reasoning", "function_call", "custom_tool_call", "function_call_output", "custom_tool_call_output"];

pub fn known_role(role: &str) -> bool {
    matches!(role, "system" | "developer" | "user" | "assistant" | "tool" | "function")
}

pub fn visit_members(
    store: &ByteStore,
    index: &JsonIndex,
    container: u32,
    mut visit: impl FnMut(Child) -> Result<bool, StoreError>,
) -> Result<(), StoreError> {
    let total = index.containers.get(container as usize).map_or(0, |c| c.children);
    let mut at = 0;
    while at < total {
        let page = json::children(store, index, container, at, 128)?;
        if page.is_empty() {
            break;
        }
        for child in page {
            at += 1;
            if !visit(child)? {
                return Ok(());
            }
        }
    }
    Ok(())
}
pub fn read_string(store: &ByteStore, span: Span) -> Result<String, StoreError> {
    read_string_encoding(store, span, encoding_rs::UTF_8)
}
pub fn read_string_encoding(
    store: &ByteStore,
    span: Span,
    encoding: &'static encoding_rs::Encoding,
) -> Result<String, StoreError> {
    let bytes = store.read(span.start, span.end.min(span.start + 4096))?;
    let decoded = encoding.decode_without_bom_handling(&bytes).0;
    Ok(String::from_utf8_lossy(&json::unescape(decoded.as_bytes())).into_owned())
}
pub fn named_fields(
    store: &ByteStore,
    index: &JsonIndex,
    container: u32,
    names: &[&str],
) -> Result<HashMap<String, Child>, StoreError> {
    let mut result = HashMap::with_capacity(names.len());
    if index.containers.get(container as usize).is_none_or(|c| c.kind != Kind::Object) {
        return Ok(result);
    }
    visit_members(store, index, container, |child| {
        if let Some(key) = child.key.filter(|s| s.end - s.start <= 4096) {
            let key = read_string(store, key)?;
            if names.contains(&key.as_str()) {
                result.entry(key).or_insert(child);
            }
        }
        Ok(result.len() < names.len())
    })?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::testutil::temp_file;
    #[test]
    fn metadata_preserves_failed_and_blank_lines_and_grows_columns() {
        let file = temp_file("jsonl-metadata", b"{\"a\":1}\n\nnope\n{\"b\":2}\n");
        let doc = Document::open(&file).unwrap();
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        let p = index.progress.read().unwrap();
        assert_eq!((p.lines, p.parsed, p.failed, p.blank, p.done), (4, 2, 1, 1, true));
        assert_eq!(index.columns(0, 128).iter().map(|c| c.key.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
    }
    #[test]
    fn a_line_cut_off_mid_string_reports_the_end_of_input_not_its_terminator() {
        let source = b"{\"ts\":\"12:04:13.722\",\"msg\":\"Proposed moving the partn\r\n{\"b\":2}\n\n";
        let file = temp_file("jsonl-truncated", source);
        let doc = Document::open(&file).unwrap();
        let first = Span { start: 0, end: source.iter().position(|&b| b == b'\n').unwrap() as u64 + 1 };
        let error = doc
            .verified(1, |store| {
                let body = content(store, first)?;
                assert_eq!(body.end, first.end - 2);
                json::scan(store, body.start..body.end, true)
            })
            .unwrap()
            .error
            .unwrap();
        assert_eq!(error.kind, json::ErrorKind::Syntax("unexpected end of input"));
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        let p = index.progress.read().unwrap();
        assert_eq!((p.lines, p.parsed, p.failed, p.blank), (3, 1, 1, 1));
    }
    #[test]
    fn detects_openai_message_and_dataset_records_without_loading_a_js_ast() {
        let file = temp_file("jsonl-adapter-detection", b"{\"role\":\"user\",\"content\":\"hi\"}\n{\"messages\":[{\"role\":\"assistant\",\"content\":\"hello\"}],\"metadata\":{}}\n");
        let doc = Document::open(&file).unwrap();
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        let p = index.progress.read().unwrap();
        assert_eq!((p.sample_parsed, p.openai_messages, p.openai_dataset), (2, 1, 1));
    }
    #[test]
    fn the_reads_cancel_flag_stops_an_index_build() {
        let file = temp_file("jsonl-cancelled", b"{\"a\":1}\n{\"b\":2}\n");
        let doc = Document::open(&file).unwrap();
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let cancelled = crate::store::cancellable(&cancel, || index.build_reserved(&doc, 1, Reservation::none()));
        assert!(matches!(cancelled, Err(DocError::Cancelled)), "{cancelled:?}");
        assert!(!index.progress.read().unwrap().done);
    }
    /// Live tail (Z95): a build an extend lands in, after its first block, ends at the length it started at, with the
    /// records, columns and charge of the same build on a twin file that never grows.
    #[test]
    fn a_build_ends_at_the_length_it_started_at() {
        use std::io::Write;
        let lines: String = (0..8_000).map(|i| format!("{{\"n\":{i}}}\n")).collect(); // 87 KB: two blocks
        let (path, twin_path) =
            (temp_file("jsonl-tail", lines.as_bytes()), temp_file("jsonl-tail-twin", lines.as_bytes()));
        let doc = std::sync::Arc::new(Document::open(&path).unwrap());
        let (at, grown) = (path.to_path_buf(), doc.clone());
        BLOCK.set(Some(Box::new(move || {
            let late = b"{\"late\":1}\n".repeat(1_000);
            std::fs::OpenOptions::new().append(true).open(&at).unwrap().write_all(&late).unwrap();
            assert!(grown.extend().unwrap().is_some());
        })));
        let (index, twin) =
            (Index::with_encoding(encoding_rs::UTF_8).unwrap(), Index::with_encoding(encoding_rs::UTF_8).unwrap());
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        twin.build_reserved(&Document::open(&twin_path).unwrap(), 1, Reservation::none()).unwrap();
        let state = |index: &Index| {
            let p = index.progress.read().unwrap().clone();
            (p.lines, p.parsed, p.failed, p.blank, p.bytes, p.done, index.column_count(), index.charged())
        };
        assert!(BLOCK.take().is_none() && doc.len() > lines.len() as u64, "the extend didn't run");
        assert_eq!(state(&index), state(&twin));
    }
    /// Everything a build leaves that a reader sees: the counters, the columns with the span each was found at, and
    /// the charge.
    fn left(index: &Index) -> String {
        let p = index.progress.read().unwrap();
        let columns: Vec<_> = index.columns(0, usize::MAX).into_iter().map(|c| (c.key, c.span)).collect();
        let counts = (p.lines, p.parsed, p.failed, p.blank, p.bytes, p.done, p.first_failed);
        let sample = (p.sample_parsed, p.claude, p.openai_messages, p.openai_dataset, &p.error, &p.table_off);
        format!("{counts:?} {sample:?} {columns:?} {}", index.charged())
    }
    /// `bytes` built to its first cut, then appended to and gone on with at each later cut and at its end.
    fn grown(name: &str, bytes: &[u8], cuts: &[usize]) -> Index {
        use std::io::Write;
        let path = temp_file(name, &bytes[..cuts[0]]);
        let doc = Document::open(&path).unwrap();
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        for pair in cuts.iter().copied().chain([bytes.len()]).collect::<Vec<_>>().windows(2) {
            if pair[1] > pair[0] {
                file.write_all(&bytes[pair[0]..pair[1]]).unwrap();
                assert!(doc.extend().unwrap().is_some(), "{name}: the extend didn't grow it");
                index.go_on_reserved(&doc, 1, Reservation::none()).unwrap();
            }
        }
        index
    }
    /// Live tail (Z95): a file cut anywhere (inside a string, a CRLF, a multi-byte character, a record that is valid
    /// only until its line goes on, before a blank tail, at a newline), built to the cut and gone on with after it,
    /// leaves what a build of the whole file leaves. So does one cut twice, and one that grows a byte at a time.
    #[test]
    fn a_build_gone_on_with_after_any_cut_leaves_what_the_whole_files_build_does() {
        let body = concat!(
            "{\"a\":1,\"s\":\"héllo € 😀\"}\r\n",
            "\r\n",
            "nope\n",
            "{\"b\":[1,{\"c\":\"x\\\"y\"}],\"d\":{\"e\":null}}\n",
            "{\"late\":1}tail\n",
            "   \n",
            "{\"a\":2,\"f\":\"\\\\n\"}\n",
            "{\"g\":true}\n",
        );
        let files = [format!("{body}\n\n"), format!("{body}{{\"h\":\"unterminated")];
        for (k, bytes) in files.iter().map(|file| file.as_bytes()).enumerate() {
            let whole = left(&grown(&format!("jsonl-whole-{k}"), bytes, &[bytes.len()]));
            for cut in 0..=bytes.len() {
                assert_eq!(
                    left(&grown(&format!("jsonl-cut-{k}-{cut}"), bytes, &[cut])),
                    whole,
                    "file {k} cut at {cut}"
                );
            }
            for first in (0..bytes.len()).step_by(7) {
                for second in (first + 1..bytes.len()).step_by(11) {
                    let index = grown(&format!("jsonl-cuts-{k}-{first}-{second}"), bytes, &[first, second]);
                    assert_eq!(left(&index), whole, "file {k} cut at {first} and {second}");
                }
            }
            let every: Vec<_> = (0..bytes.len()).collect();
            assert_eq!(left(&grown(&format!("jsonl-bytes-{k}"), bytes, &every)), whole, "file {k} a byte at a time");
        }
    }
    /// What a reader of the transcript graph sees: whether it's ready and why not, its schema and census, and every
    /// entry with its links, every item and the order.
    fn graph(index: &Index) -> String {
        let g = index.transcript.lock().unwrap();
        let c = &g.census;
        let census = (c.messages, c.events, c.branches, c.sidechains, c.calls, c.matched_results, c.unmatched_results);
        format!("{:?} {:?} {:?} {census:?} {:?} {:?} {:?}", g.ready, g.reason, g.schema, g.entries, g.items, g.main)
    }
    /// `grown`, with the graph finished again (`refinish`, as Transcript asks for it) after each continuation when
    /// `each`, and otherwise only once at the end.
    fn followed(name: &str, bytes: &[u8], cuts: &[usize], each: bool) -> Index {
        use std::io::Write;
        let path = temp_file(name, &bytes[..cuts[0]]);
        let doc = Document::open(&path).unwrap();
        let index = Index::with_encoding(encoding_rs::UTF_8).unwrap();
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        for pair in cuts.iter().copied().chain([bytes.len()]).collect::<Vec<_>>().windows(2) {
            if pair[1] > pair[0] {
                file.write_all(&bytes[pair[0]..pair[1]]).unwrap();
                assert!(doc.extend().unwrap().is_some(), "{name}: the extend didn't grow it");
                index.go_on_reserved(&doc, 1, Reservation::none()).unwrap();
                if each {
                    index.refinish().unwrap();
                }
            }
        }
        index.refinish().unwrap();
        index
    }
    /// A Claude Code session: a summary, a tool call whose result comes after an event, a sidechain, parallel calls of
    /// one message, a branch at the latest leaf's fork, and a rerun of a record after a `bridge-session` record.
    fn session() -> String {
        let record = |kind: &str, uuid: &str, parent: &str, extra: &str, content: &str| {
            format!(
                "{{\"type\":\"{kind}\",\"uuid\":\"{uuid}\",\"parentUuid\":{parent}{extra},\"timestamp\":\"2026-11-29T10:00:00Z\",\
                 \"message\":{{\"role\":\"{kind}\",\"content\":{content}}}}}\n"
            )
        };
        let call = |id: &str| {
            format!("[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"Read\",\"input\":{{\"path\":\"x\"}}}}]")
        };
        let result = |id: &str| format!("[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":\"r\"}}]");
        [
            "{\"type\":\"summary\",\"summary\":\"s\",\"leafUuid\":\"a3\"}\n".to_string(),
            record("user", "u0", "null", "", "\"start\""),
            record("assistant", "a1", "\"u0\"", "", &call("t1")),
            "{\"type\":\"system\",\"uuid\":\"e1\",\"parentUuid\":\"a1\"}\n".to_string(),
            record("user", "u1", "\"a1\"", "", &result("t1")),
            record("user", "s0", "\"a1\"", ",\"isSidechain\":true", "\"task\""),
            record("assistant", "s1", "\"s0\"", ",\"isSidechain\":true", "\"found\""),
            record("assistant", "p", "\"u1\"", "", &call("t2")).replace("\"message\":{", "\"message\":{\"id\":\"M\","),
            record("assistant", "q", "\"p\"", "", &call("t3")).replace("\"message\":{", "\"message\":{\"id\":\"M\","),
            record("user", "r2", "\"p\"", "", &result("t2")),
            record("user", "r3", "\"q\"", "", &result("t3")),
            record("assistant", "b1", "\"r3\"", "", "\"old\""),
            "{\"type\":\"bridge-session\",\"sessionId\":\"s\"}\n".to_string(),
            record("user", "u0", "null", ",\"slug\":\"rerun\"", "\"start\""),
            record("assistant", "a3", "\"r3\"", "", "[{\"type\":\"text\",\"text\":\"answer\"}]"),
        ]
        .concat()
    }
    /// OpenAI chat messages: a call, its result, and a reply.
    fn chat() -> String {
        [
            "{\"role\":\"system\",\"content\":\"s\"}\n",
            "{\"role\":\"user\",\"content\":\"q\"}\n",
            "{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[{\"id\":\"c1\",\"type\":\"function\",\"function\":{\"name\":\"f\",\"arguments\":\"{}\"}}]}\n",
            "{\"role\":\"tool\",\"tool_call_id\":\"c1\",\"content\":\"r\"}\n",
            "{\"role\":\"assistant\",\"content\":\"done\"}\n",
        ]
        .concat()
    }
    /// A Codex session: its metadata, a question, reasoning, a call whose output comes after an event, and a reply.
    fn codex() -> String {
        let record = |n: usize, kind: &str, payload: &str| {
            format!(r#"{{"timestamp":"2026-11-29T10:00:0{n}.000Z","ordinal":{n},"type":"{kind}","payload":{payload}}}"#)
                + "\n"
        };
        [
            record(0, "session_meta", r#"{"id":"s1","cwd":"/work"}"#),
            record(
                1,
                "response_item",
                r#"{"type":"message","role":"user","content":[{"type":"input_text","text":"q"}]}"#,
            ),
            record(2, "response_item", r#"{"type":"reasoning","summary":[{"type":"summary_text","text":"t"}]}"#),
            record(3, "response_item", r#"{"type":"function_call","name":"f","arguments":"{}","call_id":"c1"}"#),
            record(4, "event_msg", r#"{"type":"token_count","info":null}"#),
            record(5, "response_item", r#"{"type":"function_call_output","call_id":"c1","output":"r"}"#),
            record(
                6,
                "response_item",
                r#"{"type":"message","role":"assistant","content":[{"type":"output_text","text":"a"}]}"#,
            ),
        ]
        .concat()
    }
    /// Live tail (Z95): a session cut anywhere (at a record boundary, inside a record, before the third record that
    /// matches its schema, between a tool call and its result, inside a sidechain), built to the cut, gone on with and
    /// finished again, leaves the graph a build of the whole file leaves: its entries with their links, items, order,
    /// census, readiness and reason. So does one cut twice, and one that grows a byte at a time, finished again each
    /// time or only at the end. Its last record still without its newline is one the graph takes back.
    #[test]
    fn a_transcript_followed_after_any_cut_is_the_whole_files_build() {
        for (name, body) in [("claude", session()), ("chat", chat()), ("codex", codex())] {
            let files = [body.clone(), body.trim_end().to_string()];
            for (k, bytes) in files.iter().map(|file| file.as_bytes()).enumerate() {
                let whole = graph(&grown(&format!("jsonl-graph-{name}-{k}"), bytes, &[bytes.len()]));
                assert!(whole.starts_with("true None"), "{name}: {whole}");
                // Without its last newline, the file differs only in its last record: those cuts are the new ones.
                for cut in (0..=bytes.len()).filter(|cut| k == 0 || cut + 300 >= bytes.len()) {
                    let index = followed(&format!("jsonl-graph-{name}-{k}-{cut}"), bytes, &[cut], false);
                    assert_eq!(graph(&index), whole, "{name} {k} cut at {cut}");
                }
                for first in (0..bytes.len()).step_by(97) {
                    for second in (first + 1..bytes.len()).step_by(89) {
                        let each = (first + second) % 2 == 0;
                        let name = format!("jsonl-graphs-{name}-{k}-{first}-{second}");
                        let index = followed(&name, bytes, &[first, second], each);
                        assert_eq!(
                            graph(&index),
                            whole,
                            "{name} cut at {first} and {second}, finished each time: {each}"
                        );
                    }
                }
                let every: Vec<_> = (0..bytes.len()).collect();
                for each in [false, true] {
                    let index = followed(&format!("jsonl-graph-bytes-{name}-{k}-{each}"), bytes, &every, each);
                    assert_eq!(graph(&index), whole, "{name} {k} a byte at a time, finished each time: {each}");
                }
            }
        }
    }
    /// Live tail (Z95): until 200 parsed records are sampled, a file with no schema yet can still get one. Here the
    /// 200th parses only until its line goes on (`{"a":1}`, then `x`), so the next record, the third of Claude Code's,
    /// is the 200th: cut after `{"a":1}`, the graph waits rather than turn off. A file of 200 with none stays off.
    #[test]
    fn a_file_with_no_schema_yet_gets_one_until_200_records_are_sampled() {
        let claude = |i: usize| {
            format!(
                "{{\"type\":\"user\",\"uuid\":\"u{i}\",\"parentUuid\":{},\"message\":{{\"role\":\"user\",\"content\":\"q\"}}}}\n",
                if i == 0 { "null".into() } else { format!("\"u{}\"", i - 1) }
            )
        };
        let generic: String = (0..197).map(|i| format!("{{\"n\":{i}}}\n")).collect();
        let late = format!("{}{}{generic}{{\"a\":1}}x\n{}{}", claude(0), claude(1), claude(2), claude(3));
        let whole = graph(&grown("jsonl-schema-late", late.as_bytes(), &[late.len()]));
        assert!(whole.starts_with("true None Some(\"claude-code-v1\")"), "{whole}");
        let at = late.find("{\"a\":1}x").unwrap();
        for cut in (at..late.len()).chain([0, 5, claude(0).len() + 3]) {
            let index = followed(&format!("jsonl-schema-late-{cut}"), late.as_bytes(), &[cut], false);
            assert_eq!(graph(&index), whole, "cut at {cut}");
        }
        let full: String = (0..200).map(|i| format!("{{\"n\":{i}}}\n")).collect();
        let none = format!("{full}{}{}{}", claude(0), claude(1), claude(2));
        let whole = graph(&grown("jsonl-schema-none", none.as_bytes(), &[none.len()]));
        assert!(
            whole.starts_with("false Some(\"No supported transcript schema was detected in the first 200"),
            "{whole}"
        );
        assert_eq!(graph(&followed("jsonl-schema-none-cut", none.as_bytes(), &[full.len()], false)), whole);
        assert_eq!(
            grown("jsonl-schema-none-charge", none.as_bytes(), &[full.len()]).transcript.lock().unwrap().charged(),
            0
        );
    }
    /// Live tail (Z95): at the graph's entry limit, following ends as a build of the whole file does, both ways. Each
    /// counts the records observed: a last record read again counts once, and the copies `finish` left out still
    /// count. So `MAX_ENTRIES` records whose last had no newline are still a Transcript once it comes, and 501 more
    /// with 1,000 copies are not, though without the copies they would fit.
    #[test]
    fn a_transcript_followed_at_its_entry_limit_ends_as_the_whole_files_build() {
        use crate::transcript::MAX_ENTRIES;
        // Too many entries to print: whether it's ready and why not, and its sizes.
        let sizes = |index: Index| {
            let g = index.transcript.lock().unwrap();
            format!("{} {:?} {} {} {}", g.ready, g.reason, g.entries.len(), g.items.len(), g.main.len())
        };
        let claude = |i: usize| {
            format!(
                "{{\"type\":\"user\",\"uuid\":\"u{i}\",\"parentUuid\":{},\"message\":{{\"role\":\"user\",\"content\":\"q\"}}}}\n",
                if i == 0 { "null".into() } else { format!("\"u{}\"", i - 1) }
            )
        };
        let head: String = (0..3).map(claude).collect();
        let at = format!("{head}{}", "0\n".repeat(MAX_ENTRIES - 3));
        let whole = sizes(grown("jsonl-limit-whole", at.as_bytes(), &[at.len()]));
        assert!(whole.starts_with(&format!("true None {MAX_ENTRIES} ")), "{whole}");
        assert_eq!(sizes(followed("jsonl-limit-newline", at.as_bytes(), &[at.len() - 1], false)), whole);
        let copies = format!("{head}{}{}", claude(2).repeat(1_000), "0\n".repeat(MAX_ENTRIES + 501 - 1_003));
        let whole = sizes(grown("jsonl-limit-copies-whole", copies.as_bytes(), &[copies.len()]));
        assert!(whole.starts_with("false Some(\"Transcript graph exceeds its memory or record limit"), "{whole}");
        // Built 1,000 records short, its copies dropped, then gone on with them, finished again between.
        let cuts = [copies.len() - 2_000, copies.len() - 1_600];
        let index = followed("jsonl-limit-copies", copies.as_bytes(), &cuts, true);
        assert_eq!(sizes(index), whole);
    }
    /// Live tail (Z95): a continuation's `bytes` reaches the length, where `describe` reads `done`, only once its last
    /// record, without a newline, is counted. After its last block that record isn't yet.
    #[test]
    fn a_continuation_reaches_the_length_only_once_its_unterminated_last_record_is_counted() {
        use std::io::Write;
        let path = temp_file("jsonl-tail-done", b"{\"a\":1}\n");
        let doc = Document::open(&path).unwrap();
        let index = std::sync::Arc::new(Index::with_encoding(encoding_rs::UTF_8).unwrap());
        index.build_reserved(&doc, 1, Reservation::none()).unwrap();
        std::fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(b"{\"b\":2}\n{\"c\":").unwrap();
        assert!(doc.extend().unwrap().is_some());
        let (seen, at) = (std::sync::Arc::new(Mutex::new(None)), index.clone());
        let saw = seen.clone();
        BLOCK.set(Some(Box::new(move || {
            let p = at.progress.read().unwrap();
            *saw.lock().unwrap() = Some((p.lines, p.bytes));
        })));
        index.go_on_reserved(&doc, 1, Reservation::none()).unwrap();
        assert_eq!(*seen.lock().unwrap(), Some((2, 8)), "after the last block: 2 lines, and short of the length");
        let p = index.progress.read().unwrap();
        assert_eq!((p.lines, p.failed, p.bytes, p.done), (3, 1, doc.len(), true));
    }
}
