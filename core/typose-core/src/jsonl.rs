//! Streaming JSONL metadata. Record payloads remain file-backed and are parsed only while in use.
use std::collections::HashMap;
use std::sync::{Mutex, RwLock};

use crate::budget::{OverBudget, Reservation};
use crate::doc::{DocError, Document};
use crate::json::{self, Child, JsonIndex, Kind, Span};
use crate::store::{ByteStore, StoreError, cancelled};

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
    /// from its start. The transcript graph stays as the build finished it. A record the budget can't scan stops it
    /// with `Memory`, unfrozen: what it has counted stays, and the next call picks up at that record.
    pub fn go_on_reserved(&self, doc: &Document, generation: u32, _temp: Reservation) -> Result<(), DocError> {
        if !self.progress.read().unwrap().done {
            return Err(DocError::Invalid("A JSONL index goes on only once it is built".into()));
        }
        match doc.verified(generation, |store| self.scan(doc, store, true))? {
            Some(over) => Err(DocError::Memory(over)),
            None => Ok(()),
        }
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
                let index = match self.parse(store, span)? {
                    Ok(index) => index,
                    Err(over) => return Ok(Some(over)),
                };
                self.take_back(&mut resume);
                self.record(store, &index, span, resume.line, continuing)?;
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
            let index = match self.parse(store, span)? {
                Ok(index) => index,
                Err(over) => return Ok(Some(over)),
            };
            self.take_back(&mut resume);
            let before = Tail {
                progress: self.progress.read().unwrap().clone(),
                columns: self.column_count(),
                charge: self.charge.lock().unwrap().bytes(),
            };
            self.record(store, &index, span, resume.line, continuing)?;
            resume.tail = Some(before);
        }
        // `done` at the length (`describe`) only once every record is counted: one the budget refused leaves it short.
        self.progress.write().unwrap().bytes = len;
        Ok(None)
    }
    /// What the last record added while it had no newline goes, now that it's read again: the counters, the columns
    /// and their charge are as they were before it. `done` and `bytes` stay.
    fn take_back(&self, resume: &mut Resume) {
        let Some(tail) = resume.tail.take() else { return };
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
    /// A record's scan; `Err` when the budget can't hold it.
    fn parse(&self, store: &ByteStore, span: Span) -> Result<Result<JsonIndex, OverBudget>, StoreError> {
        let body = content(store, span)?;
        let index = json::scan(store, body.start..body.end, false)?;
        match index.error.map(|error| error.kind) {
            Some(json::ErrorKind::Cancelled) => Err(StoreError::Cancelled),
            Some(json::ErrorKind::Memory(over)) => Ok(Err(over)),
            _ => Ok(Ok(index)),
        }
    }
    fn record(
        &self,
        store: &ByteStore,
        index: &JsonIndex,
        span: Span,
        line: u64,
        continuing: bool,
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
                &["type", "message", "uuid", "parentUuid", "messages", "role", "content"],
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
            let mut progress = self.progress.write().unwrap();
            progress.sample_parsed += 1;
            progress.claude += u64::from(claude);
            // A dataset line with a role and content of its own is a dataset line, once.
            progress.openai_messages += u64::from(openai_message && !dataset);
            progress.openai_dataset += u64::from(dataset);
        }
        if continuing {
            return Ok(()); // the transcript graph stays as the build finished it (Z95)
        }
        let progress = self.progress.read().unwrap();
        let undetected = progress.sample_parsed >= 200 && detected_schema(&progress).is_none();
        drop(progress);
        // Held across the reads in `observe`: it comes before the document's locks (`ByteStore`'s `len`).
        let mut graph = self.transcript.lock().unwrap();
        if undetected {
            graph.reject_undetected();
        } else {
            graph.observe(store, index, line, span)?;
        }
        Ok(())
    }
}

/// Brief §5.4's detection: 3 of the first 200 parsed records match a schema. Dataset lines and message lines are both
/// OpenAI chat; the more numerous names the mode.
pub fn detected_schema(progress: &Progress) -> Option<&'static str> {
    if progress.claude >= 3 {
        Some("claude-code-v1")
    } else if progress.openai_dataset + progress.openai_messages >= 3 {
        Some(if progress.openai_dataset >= progress.openai_messages { "openai-dataset-v1" } else { "openai-chat-v1" })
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
    /// Live tail (Z95): the transcript graph is PR 8's to follow. Until then a continuation leaves it as the build
    /// finished it, which Transcript keeps showing, while the counts go on.
    #[test]
    fn going_on_leaves_the_transcript_graph_as_the_build_finished_it() {
        let record = |kind: &str, id: &str, parent: &str| {
            format!(
                "{{\"type\":\"{kind}\",\"uuid\":\"{id}\",\"parentUuid\":\"{parent}\",\"message\":{{\"id\":\"m-{id}\",\
                 \"role\":\"{kind}\",\"content\":\"text {id}\"}}}}\n"
            )
        };
        let first =
            [record("user", "u1", "none"), record("assistant", "a1", "u1"), record("user", "u2", "a1")].concat();
        let more = [record("assistant", "a2", "u2"), record("user", "u3", "a2")].concat();
        let graph = |index: &Index| {
            let graph = index.transcript.lock().unwrap();
            let census = (graph.census.messages, graph.census.events, graph.census.branches, graph.census.calls);
            (graph.ready, graph.reason.clone(), graph.entries.len(), graph.items.len(), graph.main.len(), census)
        };
        let built = grown("jsonl-transcript-first", first.as_bytes(), &[first.len()]);
        let gone_on = grown("jsonl-transcript", format!("{first}{more}").as_bytes(), &[first.len()]);
        assert!(graph(&built).0 && graph(&built).2 == 3, "{:?}", graph(&built));
        assert_eq!(graph(&gone_on), graph(&built), "the graph went on");
        let p = gone_on.progress.read().unwrap();
        assert_eq!((p.lines, p.parsed, p.claude, p.done), (5, 5, 5, true));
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
