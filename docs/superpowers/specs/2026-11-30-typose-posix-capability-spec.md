# Typose — POSIX capability spec (local-path rules on macOS and Linux)

**Status:** design only. The maintainer decided its open points on 2026-11-30 (§5). It defines security rules, which take effect as the POSIX implementation and the changes named in §5 are built.

**Base:** `main` at `9b54177`. The code files cited were read at `4c23b59`; `git diff 4c23b59 9b54177` touches none of them. Three things were re-read at `262405e`, `main` after #153:

- `core/typose-core/src/store.rs`, `core/typose-core/src/doc.rs` and `e2e/session-restore.e2e.ts`, for the parts of W22 and W24 that #153 changed. Those parts say "at `262405e`"; every other citation of these files is at `4c23b59`.
- The design brief. #153 changed two of its lines in place, so every line number cited still holds.
- The tech design. #153 changed Z95 in place (`:106`); the sentence §3.5 quotes from it is unchanged.

**How each POSIX claim is known.** Each one carries one of three marks:

- **[run L*n*]**: run on Linux, in a container; the row in Appendix A says what was run and what it printed.
- **[doc D*n*]**: documented; Appendix B gives the man page, header, source file or vendor page, its URL and the symbol.
- **[not confirmed: …]**: neither run nor documented here; the note says what would confirm it.

No macOS claim is marked run: nothing here ran on a Mac.

## 1. Scope and the promise

A *capability* in Typose is a held directory handle plus a lexically normalised path under it. Every later open walks from that handle one name at a time, and never opens the display path. On Windows the handle is a drive root, captured when the user opens a Markdown file, or a folder the user added as a root (`core/typose-core/src/local.rs:1-2`, `core/typose-core/src/local/folder.rs:1`).

The design brief promises:

- "Every opened file is untrusted, including files written by your own agents." (`docs/superpowers/specs/2026-10-20-typose-design-brief.md:310`)
- A local link opens inside Typose "only if the target is a **regular file of a supported format**" (design brief `:313`).
- UNC paths and `smb://` URLs are never touched without a click: "Paths Typose never touches without a click: UNC paths (`\\host\…`, `//host/…`) and `smb://` URLs." (design brief `:324-325`). The brief's one exception, for an open file whose path reaches a share through a link, ended with #153 on 2026-11-30, which removed it there and from §7.9 (`:684`).
- Device or special files are refused (design brief `:326`).
- In indexing, "Symlinks and junctions are **not followed**." (design brief `:274`)
- Relative links resolve against the file's folder, and a leading `/` against its root (design brief `:289-292`).

Today these rules are built only on Windows. On macOS and Linux, folder roots, local links and local images are refused (`core/typose-core/src/local.rs:115-119`, `core/typose-core/src/local/folder.rs:39-43`).

This document does three things:

- §2 lists every Windows check, as built.
- §3 gives the POSIX rule that takes each check's place, and says how each fact is known.
- §4 lists what tool-call path links need.

## 2. The Windows checks, as built

Each row is one check: what it stops, where it is, and the test that pins it. "e2e" rows run on Windows only unless they say otherwise (§2.8).

### 2.1 Lexical layer

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W1 | Host decoding and shape. The href is percent-decoded once. Before that, a link's href is cut at its first literal `#`, and the rest is not used. What is left with `?`, and an image's `src` with `#`, is not a local target. The only URL form taken is `file:///X:/`. The host refuses `< > " \| ? *`, any `:` after a drive, two leading separators, a leading separator unless the source is in a folder, and names ending in `.` or a space. It refuses the device names CON, PRN, AUX, NUL, COM1–9 and LPT1–9 (with ¹, ², ³). The core's list (W4) also has COM0, LPT0, CONIN$, CONOUT$ and CLOCK$, which the host's lacks (`local-target.ts:19`). | Double decoding, schemes, UNC, alternate data streams, names Win32 rewrites | `app/core-host/local-target.ts:9-36`; `app/core-host/dispatch.ts:1445-1446`, `:1598` | `app/core-host/local-target.test.ts:5-64` |
| W2 | Core bounds. The target must be non-empty, at most 32 KiB, with no control characters. `bounded` then allows at most `MAX_UNITS` = 32,767 UTF-16 units and `MAX_BYTES` = 98,301 bytes, and no U+0000–U+001F or `< > " \| ? *`. | Unbounded work; characters Windows reads differently | `core/typose-core/src/doc.rs:466-470`; `core/typose-core/src/local.rs:12-13`, `:249-257` | `core/typose-core/src/local.rs:610-644` |
| W3 | Namespace forms. Two leading separators in any mix are refused, and so are `\??\` and `/??/`. | UNC and NT device namespaces | `core/typose-core/src/local.rs:259-270` | The separator forms: `core/typose-core/src/local.rs:612-615`, `:930-940`. The `\??\` refusal has no pin of its own: W2 refuses `?` first (`local.rs:253` runs before `:266`). |
| W4 | Components. A component may not be empty, end in `.` or a space, contain `:`, or exceed 255 UTF-16 units. Device stems are refused with any extension: `CON PRN AUX NUL CONIN$ CONOUT$ CLOCK$` and `COM`/`LPT` with 0–9, ¹, ² or ³. This is checked again at every walk step. | Win32 name rewriting, streams, device opens | `core/typose-core/src/local.rs:284-298`, `:469` | `core/typose-core/src/local.rs:622-628`, `:641` |
| W5 | Drive-scoped normalisation, for a manual source, then its own folder. `/` becomes `\`. Drive-relative `C:x` is refused, and so is another drive. `.` and empty names are dropped. `..` is resolved lexically and refused above the drive root. The result must name something below the root. Capture records the source's own folder (the drive, for a file at its root), and every document opened through its links keeps it. A result outside that folder, by W6's containment test, is judged as an absolute path is (§3.9): it opens only inside an open root, or is refused with "Not inside an open folder · add its folder to open it". | Escape from the source's folder; another volume | `core/typose-core/src/local.rs:300-357`; `LocalRoute::capture` and `LocalRoute::resolve` (`local.rs`) | `core/typose-core/src/local.rs:595-608`, `:619-622`, `:630`; `local.rs`, `a_file_opened_by_itself_reaches_its_own_folder_and_below_by_relative_path`, `a_document_opened_through_a_link_keeps_the_first_files_folder`, `a_files_own_folder_is_its_parent_or_its_drives_root`; `e2e/links.e2e.ts`, "a file opened by itself opens relative links in its own folder and below, and one above it only once that folder is open" |
| W6 | Folder-scoped normalisation, for a source inside an added folder. A leading separator means the folder root. An absolute path does not resolve here: it opens only through an open root (§3.9). `..` is refused above the folder. The containment test is an ASCII case-insensitive prefix plus `\`. | Escape from the selected folder | `core/typose-core/src/local.rs:201-247` | `core/typose-core/src/local.rs:821-827`; `core/typose-core/src/doc.rs:1714-1716` |
| W7 | Link rules in the core. The source must be Markdown, and the napi layer also requires this generation's build. The capability must exist. A link opens only the types a folder entry opens (`supported`, a script among them, as text). Each resolve checks the source route again. A link to any other file resolves to the hand-off sheet, with only a path: the executable sheet for a program or script. | Links from non-Markdown files; formats with no reader; launching programs | `core/typose-core/src/doc.rs:459-487`; `core/typose-node/src/lib.rs:935-944`; `app/core-host/dispatch.ts:1602` | Markdown source: `core/typose-core/src/doc.rs:1709`. Supported formats: `doc.rs:1639`, `:1714-1716`; `e2e/hand-off.e2e.ts:445` |

### 2.2 Capture at a manual open

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W8 | A capability is captured only when the user opens a Markdown file manually. If capture fails, the document still opens, with no local links. | A capability from any other path | `core/typose-core/src/doc.rs:249`; `core/typose-core/src/local.rs:85-86` | `core/typose-core/src/doc.rs:1748-1765` |
| W9 | Capture checks the path lexically: Unicode, W2, W3, no drive-relative form. Then `std::path::absolute` (lexical), and a drive path is required. | Relative, device and network forms | `core/typose-core/src/local.rs:90-99`, `:272-282` | Folder capture of a UNC path: `core/typose-core/src/local.rs:846`. A file capture's refusals: none. |
| W10 | The held source handle is proved local. Its volume must be `FILE_DEVICE_DISK`, without `FILE_REMOTE_DEVICE`, `FILE_REMOTE_DEVICE_VSMB` or WebDAV. The handle must also pass W14. | A capability on a share, or a cloud-backed source | `core/typose-core/src/local.rs:103`, `:414-444` | none: no test makes a remote volume |
| W11 | The drive root `X:\` is opened by path, once. The comment says this "is permitted only here". It opens with traverse and read-attributes access, all share modes, `BACKUP_SEMANTICS`, `OPEN_REPARSE_POINT`, `OPEN_NO_RECALL` and identification-level QoS. Then W14 and W10 run on it. | Following a reparse at the root; a remote root | `core/typose-core/src/local.rs:104-106`, `:392-412` | Exercised on success only: `core/typose-core/src/local.rs:849-859` captures on an ordinary drive. No test makes the root open refuse. |
| W12 | The walk from the root must reach the held source. It must reach the same `FILE_ID_INFO` identity as the handle the manual open holds. | A path swapped between the manual open and the capture | `core/typose-core/src/local.rs:107-110` | `core/typose-core/src/local.rs:849-859` |

### 2.3 The walk

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W13 | One `NtCreateFile` per component, relative to the parent handle. Each call uses `FILE_OPEN_REPARSE_POINT` and identification QoS, and is case-insensitive. Inner components use `FILE_DIRECTORY_FILE` with traverse and read-attributes access, not list access; the leaf uses `FILE_NON_DIRECTORY_FILE`. All share modes are used, so files stay deletable. Files also get `FILE_OPEN_NO_RECALL`. | Following a junction, symlink or mount point; locking files | `core/typose-core/src/local.rs:450-532` | `core/typose-core/src/local.rs:861-881`, `:883-910`, `:912-928`; `core/typose-core/src/doc.rs:1723-1746` |
| W14 | Each handle is checked after its open. `GetFileType` must be `FILE_TYPE_DISK`. Refused are `REPARSE_POINT`, `OFFLINE`, `RECALL_ON_OPEN` and `RECALL_ON_DATA_ACCESS`, and any reparse tag. An inner component must be a directory and the leaf a regular file. A pending status is refused. | Pipes and devices; reparse points; cloud placeholders that would download | `core/typose-core/src/local.rs:534-572` | Reparse tag and kind: `core/typose-core/src/local.rs:912-928`, `:930-944`. The cloud attributes and `GetFileType` alone: none. |
| W15 | Every later open walks again: the initial open, each identity check, Reload, the index handle and images. A derived document never regains path access, Reload included. | A display path that now leads elsewhere | `core/typose-core/src/local.rs:142-158`; `core/typose-core/src/doc.rs:222-224`, `:265-290`, `:500-548`, `:556-570` | `core/typose-core/src/doc.rs:1625-1662`, `:1767-1788`, `:1802-1829`; `e2e/links.e2e.ts:160`, `:201` |

### 2.4 Identity and the saved session

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W16 | Route identity is `FILE_ID_INFO`: a 64-bit volume serial and a 128-bit file id. It is compared at capture, at a folder open, at a folder entry (file id only), at binding, at every local read check and for images. | A replaced file passing as the original | `core/typose-core/src/local.rs:177-188`, `:574-588`; `core/typose-core/src/local/folder.rs:129`, `:269-271`, `:305`; `core/typose-core/src/doc.rs:532-547`; `core/typose-core/src/image_resource.rs:104-110` | `core/typose-core/src/local.rs:780-795`; `core/typose-core/src/image_resource.rs:578-598` |
| W17 | Manual identity is `GetFileInformationByHandle`: a 32-bit volume serial and a 64-bit index, plus size and modified time. It is taken from the same handle as the bytes. Each read check takes it again from the path. The same id with a larger size is growth; anything else freezes. | Atomic replace, truncation, a swap while opening | `core/typose-core/src/doc.rs:44-66`, `:190-203`, `:234-240`, `:572-615` | `core/typose-core/src/doc.rs:908-929`, `:960-985`, `:1593-1623` |
| W18 | Within one run, a closed derived tab keeps only its route, under a ticket bound to the core session. A ticket from another session is Stale. | A route outliving its core | `app/core-host/dispatch.ts:1441-1497`; `core/typose-node/src/lib.rs:612-618` | `e2e/navigation-state.e2e.ts:35`; `e2e/tabs.e2e.ts:379` |
| W19 | Saved-session format and restore. Format: a root is `{path, identity}`, with identity `{volume:016x}-{file id: 32 hex}`. The host and the session validator accept only `^[0-9a-f]{16}-[0-9a-f]{32}$`; an invalid identity discards the whole saved session. A folder tab is the root's path and identity plus name segments, with no `.`, `..` or separators. Restore: a network root stays unopened. Any other root is captured again by path and compared; on a mismatch the root is removed with "Folder changed · select it again using Locate…". Folder tabs reopen by listing names under the matching root, never by path. Manual tabs reopen by path. Link-reached tabs return unopened: "The source must be selected again after restart". Quick open also skips a changed root. | Authority over a different folder at a remembered path | `core/typose-core/src/local/folder.rs:60-73`; `app/core-host/dispatch.ts:1186-1188`; `app/shared/session.ts:33-35`, `:44-49`, `:67-73`; `app/renderer/App.tsx:192-211`; `app/renderer/ReaderCard.tsx:1520-1538`, `:1550-1580`, `:1601-1624`; `app/renderer/workspace-search.ts:12-19` | `app/main/session-store.test.ts:47-62`; `e2e/session-restore.e2e.ts:122`, `:141`; `e2e/workspace-controls.e2e.ts:249`; `e2e/links.e2e.ts:160` |

### 2.5 Network paths

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W20 | Links and images never name a share. W1 and W3 apply. The sanitizer makes `//host`, `\\host` and every scheme but http, https and mailto inert. For images it also refuses mailto, and every `file:` form except `file:///X:/`. | A render or click reaching a host and sending credentials | `core/typose-core/src/sanitize.rs:217-249` | `core/typose-core/src/sanitize.rs:383-402`, `:416-430`; `core/typose-core/src/local.rs:612-615` |
| W21 | Capture proves the volume local (W10, W11). | A capability on a share | as W10 | as W10 |
| W22 | Launch and live tail. `store::network` returns true for UNC paths. It also returns true for a drive letter that maps to the network redirector, directly or through a `subst` chain. It uses string work and `QueryDosDeviceW`. Since #153 it also reads the links on the path's local part as W24 does and stops at the first share it reaches, so nothing on a share is opened (`store.rs:167-181`, `:255-273` at `262405e`). Restore leaves such roots and tabs unopened, and the live-tail poll skips them. On Unix it always returns false. | Touching a share at launch or once a second | `core/typose-core/src/store.rs:164-177`, `:238-320`; `app/renderer/App.tsx:195`; `app/renderer/ReaderCard.tsx:1588`; `app/renderer/follow.ts:44-46` | `core/typose-core/src/doc.rs:1453-1481`; `e2e/session-restore.e2e.ts:72`; `app/renderer/follow.test.ts:100`. Links, at `262405e`: `doc.rs:1502`, `:1537`; `e2e/session-restore.e2e.ts:104` |
| W23 | Drops and hand-offs refuse network and device forms before anything touches them. | A drop or hand-off reaching a host | `app/main/launch.ts:42-55`; `app/main/handoff.ts:33-42` | `app/main/launch.test.ts:68`; `app/main/handoff.test.ts:62`, `:101` |

### 2.6 Devices, pipes and other non-files

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W24 | A manual open is refused before it opens the file, in four steps. (1) The path form: `\\.\`, `\\?\` and `\??\`; pipe, mailslot and `IPC$` shares; reserved names in the last component. (2) The drive letter's DOS-device target, read with `QueryDosDeviceW`: pipe, mailslot and other device aliases are refused, and `subst` and redirector targets are translated. (3) Every link in the path, resolved as text from its own attributes and target, up to 32 links. The target is never opened, but the attributes of each component of the path it leads to are read (`store.rs:370`, `:388`). Since #153, a target that reaches a share ends the walk with "a link to a network share" before anything on the share is queried (`store.rs:241-243` at `262405e`). A manual open does not take that answer as a refusal: it goes on to the path, as an open of a UNC path does (`store.rs:134-146`, `doc.rs:238-241` at `262405e`). (4) A query-only open, and "a folder" or "not a regular file". | Connecting to a pipe server; opening a device | `core/typose-core/src/store.rs:129-144`, `:182-236`, `:264-392` | `core/typose-core/src/doc.rs:1176-1217`, `:1329-1375`, `:1483-1509`. Links to a share, at `262405e`: `doc.rs:1524`, `:1573` |
| W25 | The open refuses a handle that isn't a disk file. On Windows: `GetFileType` must be disk, the file must be regular, and identification QoS is used. On Unix: `O_NONBLOCK`, then `fstat` must say regular. | A path swapped to a pipe or FIFO after W24 | `core/typose-core/src/store.rs:407-432` | `core/typose-core/src/doc.rs:1571-1585` (Unix FIFO); `e2e/open-paths.e2e.ts:149` (not on Windows) |
| W26 | Later checks of a manual document run W24's link walk again before their by-path stat. The index reopens the handle, never the path. | A path re-pointed at a pipe after the open | `core/typose-core/src/doc.rs:603-615`; `core/typose-core/src/store.rs:691-713` | `core/typose-core/src/doc.rs:1511-1569` |
| W27 | The by-path windows. See the paragraph below. | — | `core/typose-core/src/store.rs:134-149`, `:407-423`; `core/typose-core/src/doc.rs:235-249`, `:607-614`; `core/typose-core/src/local.rs:104-106`, `:400-410` | the races themselves: none |

**W27, stated exactly.** The comment on `query_open` says a swap may win "the race between the route walk and this open" (`core/typose-core/src/store.rs:146-149`). There are four such windows, each a by-path open made after a check, or with none before it:

- **Manual open.** In `Document::open_with`, `route_refusal` returns (`store.rs:134`, via `doc.rs:235`). Then the display path is opened by name twice: by `query_open` (`store.rs:140`) and by `open_regular` (`store.rs:409-423`, called at `doc.rs:239`).
- **Each later identity check of a manually opened document.** `route_refusal` runs at `doc.rs:609`. Then `FileId::of` opens the path at `doc.rs:614` (`doc.rs:47`).
- **Capture's root open.** After the manual open's `route_refusal` (`doc.rs:235`), capture (`doc.rs:249`) opens `X:\` by name (`local.rs:106`, `:400-408`) and checks it only after the open (`local.rs:409-410`).
- **Folder capture's root open.** `addRoot` (`app/core-host/dispatch.ts:1183`) calls `FolderRoot::capture` (`core/typose-node/src/lib.rs:665`), which opens `X:\` by name (`core/typose-core/src/local/folder.rs:237`, `local.rs:400-408`) with no route check before it.

In any of these windows, a junction on the path can be re-pointed at `\??\pipe\`, or the drive letter redefined. `DefineDosDeviceW` needs no privilege (`doc.rs:1402-1403`). The open then connects to whatever now answers. Every one of these opens uses identification-level QoS (`store.rs:146-149`, `:160`, `:421-422`; `local.rs:407`), which lets a pipe server identify the caller but not impersonate it. The handle is refused after the open: `open_regular` as not a disk file (`store.rs:425-431`), a root by W14 and W10 (`local.rs:409-410`).

Route walks themselves open no display path. Links, folder entries, images and saved routes walk from a held handle.

### 2.7 Folder roots, images and hand-off

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W28 | Folder capture runs W9 and W11, and opens the final directory with list access. W10's proof covers only the drive root (`local.rs:410`), not the folder handle. At most 16 roots. On Unix it is refused: "folder browsing is currently available on Windows only". | As W9 and W11 | `core/typose-core/src/local/folder.rs:34-44`, `:215-259`; `app/core-host/dispatch.ts:1173` | `core/typose-core/src/local.rs:743-796`, `:830-847` |
| W29 | Listing filters. Names that fail W2 or W4 are skipped. Hidden means a leading dot or the HIDDEN attribute. Reparse, offline, recall or tagged entries list as unsupported and are never walked. Bounds: 4,096 nodes per root and 64 pending scans. | Walking through a junction; unbounded tables | `core/typose-core/src/local/folder.rs:12-15`, `:366-435` | `core/typose-core/src/local.rs:743-796`, `:830-847` |
| W30 | An entry opens by walking from the folder handle. The listed 128-bit id must match, or "folder entry changed; refresh the folder". Only files from the supported list open. | A replaced entry opening under an old id | `core/typose-core/src/local/folder.rs:122-134`, `:204-212`, `:261-290` | `core/typose-core/src/local.rs:780-795` |
| W31 | Binding a manual document to a root. It happens only at open or Reload, longest root first. The walk from the root must reach the held source's identity. A root added later does not change an open document's own scope until Reload; its absolute links and images follow §3.9. | A display path claiming a root it isn't in | `app/core-host/dispatch.ts:340-343`, `:1627-1632`; `core/typose-core/src/local/folder.rs:292-310`; `core/typose-core/src/doc.rs:411-419` | `core/typose-core/src/local.rs:798-828`; `core/typose-core/src/doc.rs:1694-1721` |
| W32 | Local images. The source must be Markdown with this generation's build. The host takes relative paths and `file:///X:/`, never a leading separator. The core resolves a relative path through the held capability and an absolute one through an open root (§3.9), with any extension. The file must be regular and at most 8 MiB. It is read once; then the source is checked, the route walked again, and identity, size and modified time compared on both handles. | Image reads outside the capability; reading a file that changed | `app/core-host/dispatch.ts:1530-1534`; `core/typose-core/src/image_resource.rs:58-113` | `core/typose-core/src/image_resource.rs:578-598`; `e2e/images.e2e.ts:12`, `:264` |
| W33 | Hand-off and external URLs. A hand-off needs a one-shot gesture token, at most a second old; the press that opens a hand-off sheet hands nothing off, and its token is spent as the sheet appears. The path must be one main granted, or one the core resolves for a held document, entry or link. It must be a plain local absolute path in normal form. For a sidebar entry or a link, main looks at each part of the path with `lstat`, from the top down, and refuses a symbolic link or junction before anything follows it; a file opened by hand is not walked. The walk sees the path as it is at the press. A folder a volume is mounted in reads as a plain folder, and is not refused: Windows mounts only local volumes there. Open with default app takes only allowlisted extensions, and never a program or a folder; main stats the path for the folder test. On Linux it also refuses `.jsonc`, `.jsonl` and `.ndjson`, whose default app the system picks by their contents. `.html`, `.svg` and `.xml` go only through the warning sheet's own action, which takes nothing else. External URLs: only http, https and mailto, and only from the app's main frame. | Launching programs; acting on a page's choice; a link that leads somewhere else, a network share included | `app/main/handoff.ts:39-196`; `app/shared/handoff.ts:4-45`; `app/main/index.ts:473-492`; `app/preload/index.ts:77-104`, `:136`; `app/renderer/ReaderCard.tsx:152`; `app/main/external.ts:23-61` | `app/main/handoff.test.ts:44-464`; `app/main/external.test.ts:15-153`; `e2e/hand-off.e2e.ts:114`, `:237`, `:487`, `:584` |

### 2.8 Platform skips in e2e

`grep -n "win32\|test.skip\|quiet(" e2e/*.ts` finds 35 `test.skip(process.platform !== 'win32', …)` calls. They break down as:

- 2 skip the Windows title-bar tests: `e2e/chrome.e2e.ts:50`, `:77`. They concern no path.
- 30 skip because the capability backend is Windows-only. Their reasons are "local capability backend (is) currently Windows-only", "folder browsing is currently Windows-only", "the packaged local-route backend…" and "private-byte qualification and local backend…". They cover links, link peeks, navigation, folder sidebar and quick open, images, session restore through roots, tabs, and the sidebar's hand-off sheets.
- 1 skips because UNC is Windows-only: `e2e/session-restore.e2e.ts:73`.
- 1 needs a Windows deny ACE: `e2e/workspace-controls.e2e.ts:250`. That test also pins root identity (W19).
- 1 is a memory qualification: `e2e/tabs.e2e.ts:441`.

These run off Windows:

- The FIFO refusal: `e2e/open-paths.e2e.ts:150`, skipped on Windows.
- The mode-bit permission test: `e2e/states.e2e.ts:39`, skipped only as root.
- The link title "Not opened" instead of "Not found": `e2e/links.e2e.ts:37`.

The `quiet()` calls bound timings only. None is a capability check.

## 3. The POSIX rule for each

### 3.1 Containment

**Rule.** The only containment is a walk from a held directory fd, one name per call. Before any call touches a name, the walk tests that name's path against the mount table (§3.5) and refuses a mount point. Typose never compares resolved path strings (`realpath`, `F_GETPATH`) to decide containment; it uses a path string only to look up the mount table and to pick a candidate root (§3.9).

**Why the table comes first.** A mount point is answered by the file system mounted on it, not by the directory it covers:

- `fstatat(…, AT_SYMLINK_NOFOLLOW)` of a mount point's name returns the mounted root: a different `st_dev`, inode 1 on tmpfs [run L24].
- `readdir` shows the covered directory's inode instead [run L25] [doc D20].
- On Linux, an automount point mounts before `RESOLVE_NO_XDEV` is checked: `__traverse_mounts` calls `follow_automount`, and `handle_mounts` tests `LOOKUP_NO_XDEV` only afterwards [doc D23].

So any test made by opening or stat-ing a name has already reached that file system's server. The mount table says the same thing without touching it.

**The walk.** At its start, the walk reads two things.

- The root fd's current path: `fcntl(fd, F_GETPATH)` on macOS [doc D5], `readlink("/proc/self/fd/N")` on Linux [run L21]. Reading it per walk keeps the path right if the root has moved.
- The mount table (§3.5).

Then, for each component, with `Q` the path so far:

1. **Table test.** If `Q/name` is a mount point in the table, of any type, the walk refuses it here. Nothing has touched it.
2. **Each inner component** opens for search only, so a directory the user may traverse but not read still works. W13 likewise asks for traverse access, not list access (`local.rs:496-497`).
   - Linux: `openat2(parent, name, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)` with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV | RESOLVE_NO_MAGICLINKS`. `O_NOFOLLOW` changes nothing under `openat2`. It matters on the `openat` fallback, where nothing else stops a symlinked directory: without it the fallback follows the link out of the root, and with it the open fails with `ENOTDIR` [run L34].
   - Why `O_PATH` on Linux: `O_RDONLY` fails with `EACCES` on an execute-only directory, while `O_PATH` passes it and the next `openat` through it reads the file [run L32] [doc D1].
   - macOS: `openat(parent, name, O_SEARCH | O_NOFOLLOW | O_NOFOLLOW_ANY | O_CLOEXEC)`. `O_SEARCH` includes `O_DIRECTORY` [doc D5]. Whether a search-only fd works as a `dirfd` on a directory without read permission is [not confirmed: run on a Mac].
   - Then `fstat`: it must be a directory. The mount backstop follows below.
3. **The leaf, first.** The table test, then `fstatat(parent, name, AT_SYMLINK_NOFOLLOW)` must say `S_ISREG`.
4. **The leaf, then.** It opens with `O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_NOCTTY | O_CLOEXEC`: through `openat2` with the same resolve flags on Linux, and with `O_NOFOLLOW_ANY` added on macOS. Then `fstat` must say `S_ISREG`, with the same `(st_dev, st_ino)` as the `fstatat`, and the mount backstop runs on the leaf too.

**The mount backstop**, for a mount made after the table was read:

- **Linux:** `RESOLVE_NO_XDEV` refuses a crossing during resolution [run L6] [run L7], a file mounted over the leaf included [run L27]. After each open, `statx` `STATX_ATTR_MOUNT_ROOT` must be clear [run L10] [run L27] [doc D4].
  - `st_dev` is not the Linux test: btrfs gives every subvolume its own device number [doc D22], so an `st_dev` change is not a mount.
  - A file bound over the leaf from the same file system keeps the root's `st_dev` [run L27].
- **macOS:** `st_dev` must equal the root's.

`.` and `..` never reach the kernel; W5 and W6 resolve them lexically. No name contains `/`. Each call therefore resolves exactly one name. The only link the kernel could follow is that name, and `O_NOFOLLOW` refuses it.

| Case | What happens | How known |
|---|---|---|
| `..` | Refused lexically above the root (W5, W6). It must never be passed: `openat(dirfd, "..")` opens the parent. | [run L3] |
| Symlink, final component | `O_NOFOLLOW` fails with `ELOOP`. | Linux [run L1] [doc D1]; macOS [doc D6] |
| Symlink, middle component | `O_DIRECTORY \| O_NOFOLLOW` fails. Linux returns `ENOTDIR`, not `ELOOP`. The walk names the reason with `fstatat(…, AT_SYMLINK_NOFOLLOW)`. | Linux [run L2]; macOS `ELOOP` for `O_NOFOLLOW` [doc D6]; macOS errno with `O_SEARCH` [not confirmed: run the walk test on a Mac] |
| Hard link | Accepted. A hard link is the file: it opens and reads the original, which may lie outside the root by name, with the same `(st_dev, st_ino)`. It cannot cross file systems. Windows accepts NTFS hard links too: W14 refuses reparse points, not link counts. macOS `O_UNIQUE` refuses any file with more than one link; it is not used, because it would refuse such files everywhere and has no Linux equivalent. | [run L11] [run L23] [run L16]; `O_UNIQUE` [doc D6] |
| Mount point, any type (an automount point included) | Refused by the table test, before any call touches the name. Its type does not matter here. | Table entries [run L28] [doc D21]; macOS [doc D12] |
| Bind mount (Linux) | Refused by the table test; mountinfo lists bind mounts, a file over a file included. The backstops catch one made after the table read. | [run L27] [run L28] [run L7] [doc D2] |
| btrfs subvolume (Linux, not a mount) | Accepted on Linux 5.8+: the table has no entry for it and `STATX_ATTR_MOUNT_ROOT` is clear. Without `statx` (Linux < 5.8), the `st_dev` fallback refuses it, which is a stated limit. | [doc D22] [doc D4] |

**Stricter options.**

- **Linux: `openat2` with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV | RESOLVE_NO_MAGICLINKS`.** It arrived in Linux 5.6 [doc D2]. In a per-name walk, BENEATH and NO_SYMLINKS add nothing. NO_XDEV adds the backstop above during resolution, though an automount trigger fires before it [doc D23].
- **macOS: `O_NOFOLLOW_ANY`.** It first appears in xnu-7195 [doc D7]. For a single name it equals `O_NOFOLLOW`.
- **macOS: `O_RESOLVE_BENEATH`.** It first appears in xnu-11417 [doc D7]. Electron 45 supports macOS 13 and later [doc D19], so not every supported Mac has it. Single names cannot escape anyway.

**Decision.** The table-tested, per-name walk is the rule on both systems.

- **Linux.** At core start, one `openat2` call decides for the whole run. If it fails, every step uses `openat` with every open flag it had, `O_NOFOLLOW` included, and drops only the `RESOLVE_*` set [run L34]. The backstop becomes `statx`, or `st_dev` before Linux 5.8 [doc D4]. Whether a seccomp filter answers `openat2` with `ENOSYS` or `EPERM` is [not confirmed: run under the Flatpak and Snap sandboxes]; either answer to the start-up probe selects the fallback. A later `EPERM` is a refusal, never a switch. The fallback's limit (a mount made after the table read is crossed before the backstop refuses it) is stated once in the UI, as AGENTS.md rule 4 asks. Where it appears is the POSIX implementation's choice.
- **macOS.** Each step adds `O_NOFOLLOW_ANY`, which costs nothing and survives a later change to multi-name opens. `O_RESOLVE_BENEATH` is not used.

**What the user sees.** "Not opened: symbolic links and mount points are not followed". This is new wording, replacing Windows' "reparse and cloud-backed paths are not supported" (`local.rs:565`). Escape keeps "local path escapes the selected folder" (`local.rs:207`).

**Hosted-runner test.** These are `#[cfg(unix)]` Rust tests on the Ubuntu and macOS runners.

- They build a root with a final and a middle symlink, a hard link, a FIFO and an execute-only directory.
- They trace the names the walk opens, as `OPENS` does (`local.rs:390`), and assert that nothing past a link or a mount point is touched.
- The table test is a unit test over a fixed table.
- The mount cases need privilege: `sudo mount --bind` on Ubuntu, and `hdiutil attach` of a disk image on macOS [not confirmed: hosted runners' passwordless sudo and `hdiutil` use, checked by one dispatched run].

### 3.2 The lexical layer

**Separators.** `/` and `\` are both separators in links (design brief `:290`). A POSIX name may contain `\` [run L20], but a link cannot name such a file. Tool-call paths differ (§4).

**Characters and reserved names.** W1–W4 stay on every OS. The host check already runs everywhere: `app/core-host/local-target.ts` has no platform test. So POSIX-legal names cannot be reached by a link if they contain `< > " | ? * :`, end in `.` or a space, or carry a Windows device stem [run L20]. The sidebar skips them too (§3.10). They still open manually. POSIX itself reserves only `/` and NUL.

**Non-UTF-8 names.** Paths are Rust `str` (`local.rs:90`, "local path is not Unicode"). A POSIX name that isn't UTF-8 is refused by links and skipped by listings.

**Case.**

- Windows opens case-insensitively (`OBJ_CASE_INSENSITIVE`, `local.rs:490`).
- APFS on macOS is case-insensitive by default and preserves case [doc D14].
- On Linux, overlayfs, as run, is case-sensitive [run L19]. vfat, exfat and ext4 casefolded folders fold case [not confirmed: run on each].

The brief promises a case-insensitive fallback with a "Case differs" hint (design brief `:292`). The rule:

1. Try the exact name first.
2. On `ENOENT` at any step, open a fresh handle: `openat(parent, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)`, and scan it. Never scan a `dup` of a held fd: a `dup` shares the open file's offset, so the second scan of a held root found nothing [run L29].
3. Compare names under simple case folding (Unicode statuses C and S) and NFC [doc D25]. Full folding would also equate `straße.md` with `strasse.md` and `ﬁle.md` with `file.md`, which is wider than "Case differs" [doc D25].
4. Skip mount points (§3.1) and names that fail the lexical layer.
5. Read at most 4,096 entries, W29's node bound (`local/folder.rs:14`).
6. Exactly one match opens with the same steps as §3.1, and the link is marked "Case differs: ‹name›".

Otherwise the result is "Not found: ‹path›". A scan that hits the bound says "Not found: ‹folder› is too large to search for a case match". A parent without read permission gets no scan.

The fallback applies only below a root. Root membership (§3.9) compares bytes exactly on POSIX. Otherwise, on Linux a root `/home/z/Proj` would claim `/home/z/proj/x`, a different folder. macOS can tell a case-sensitive volume by `_PC_CASE_SENSITIVE` [doc D13], but the exact rule is simpler and refuses only.

**Normalisation.** APFS preserves both case and normalisation, and is normalisation-insensitive since High Sierra. HFS+ stores the normalised form [doc D14]. Linux overlayfs compares bytes [run L19]. Typose never normalises the bytes it sends; the fallback above covers NFC against NFD.

**Lengths.** The 32 KiB target bound and the 32,767-unit path bound (W2) stay on every OS. A POSIX component is limited to 255 bytes, not 255 UTF-16 units. That is NAME_MAX on Linux [run L20] and on macOS [doc D13], and the kernel's `ENAMETOOLONG` would refuse it anyway [run L20]. PATH_MAX (4096 on Linux [run L20], 1024 on macOS [doc D13]) does not bound a per-name walk. It does bound a path read back from a handle (§3.3).

**Hosted-runner test.** Unit tests of the normaliser and the folding with POSIX inputs, on every OS; `straße`/`strasse` must not match. The case-fallback test needs a case-sensitive volume (Linux runner) and a case-insensitive one (macOS runner) [not confirmed: the macOS runner's volume variant, read with `diskutil info /`]. A test runs two fallbacks under one root and expects both to find their file.

### 3.3 What replaces the drive capability for manual opens

**Windows today.** Opening a Markdown file manually captures its drive root (W8–W12) and records the file's own folder. Its relative links and images reach that folder and the folders below it, and so do those of every document opened through its links (W5). A relative target outside that folder, and a `file:///X:/` link, open only inside an open root (§3.9). The POSIX rule below reaches further.

**POSIX rule.** OP1 decided option (d): the source's mount, but never above the user's home folder when the source is under it.

- **The capability root.** It is the root of the mount that holds the source: the deepest mount point the mount table lists on the source's path (§3.5). On Linux 5.8+, `STATX_ATTR_MOUNT_ROOT` cross-checks it. `st_dev` changes are not used, because a btrfs subvolume changes `st_dev` without being a mount [doc D22]. Under (d), when the source lies under the home folder, the root is the deeper of that mount root and the home folder.
- **"Under the home folder"** is decided by handle paths, not by the home string. The home folder from `getpwuid_r(getuid())` is opened through the capture walk below, and its handle's own path is read as the source's is. The source is under it if the source handle's path lies below that handle path. Where `/home` is a symlink (Fedora Silverblue's `/home → /var/home`, for example [doc D29]), the source's handle path never lies below the string `/home/…`, so a string test would silently turn (d) into (a).
- **Relative links.** They may climb with `..` up to the root, never past it.
- **Absolute paths.** They follow §3.9, not this capability.

**The capture walk.** It is used for every capture and re-capture. Unlike §3.1's walk, it starts at `open("/", O_DIRECTORY)` and may cross mounts. For each component:

1. **Table test.** If `Q/name` is a mount point, its type must be on the local allowlist (§3.5); otherwise capture is refused before the name is touched.
2. `fstatat(parent, name, AT_SYMLINK_NOFOLLOW)`. That stat runs only after the table test, so it lands on a local file system.
3. If it is a symlink, OP3 decides. Under (a), `readlinkat(parent, name)` and splice the target in, at most 32 links, as `store.rs:202` allows. The spliced path continues from `/` for an absolute target, or from `Q` for a relative one.
4. Otherwise open the directory as §3.1's inner step, with all its open flags, `O_NOFOLLOW` included, so a symlink swapped in after the `fstatat` is refused, not followed [run L34]. Drop only `RESOLVE_NO_XDEV`, since capture may cross into a listed mount. Check its `fstatfs` type against the allowlist as a backstop.

No by-path open is made, so nothing can be re-pointed between a network test and an open.

**Mechanism.** Capture runs only in the explicit manual-open phase, as W8 does.

- **A Markdown source.** The user's own open is by path (§3.7).
  1. Read the held source handle's path: `F_GETPATH` on macOS [doc D5], or `readlink("/proc/self/fd/N")` on Linux [run L21]. The display path is not used.
  2. Run the capture walk over that path.
  3. The walk must reach the held handle's `(st_dev, st_ino)` (W12). A file deleted since the open fails here. No string test of the Linux " (deleted)" suffix is used: a live file may carry that name [run L21].
  4. Keep the root's fd from the walk.
- **A folder root.** The capture walk runs over the selected path itself. The root keeps two strings, both used in §3.9:
  - the selected path, lexically normalised, as Windows does (`local/folder.rs:229`), and shown in the sidebar;
  - the handle's own path, read with `F_GETPATH` or `/proc/self/fd` after the walk.
- **Restore.** It re-captures with the same walk. It does not open by path after a separate network test, so no re-pointed link can steer it into a mount between the two steps.

On macOS, `F_GETPATH` may return a firmlinked path such as `/Users/…`, and `F_GETPATH_NOFIRMLINK` exists [doc D5]. Two things are [not confirmed: run the capture walk on a Mac for a file under `/Users`, and list `getfsstat` there]:

- whether `O_NOFOLLOW` walks through a firmlink;
- which form `getfsstat` uses for a mount under a firmlinked folder.

Until that run, macOS table lookups test both forms of a path. The second form comes from `fcntl(fd, F_GETPATH_NOFIRMLINK)` on the same fd [doc D5].

**What the user sees.** A failed capture keeps today's behaviour: the document opens, and its links say "local files are unavailable for this source; select it manually again" (`doc.rs:471-473`).

**Hosted-runner test.** On both runners:

- Capture a source two levels below a fresh directory, and assert that `../x` opens.
- Assert that a symlinked ancestor follows OP3's choice.
- Under (d), assert that `..` above the runner's home folder is refused for a source under it.

### 3.4 File identity and the saved session

**Identity.** It is `(st_dev, st_ino)` from `fstat` on the held handle; manual documents already use it (`doc.rs:68-80`). Routes use it in place of `FILE_ID_INFO` (W16).

| Event | Effect | How known |
|---|---|---|
| Rename | Same `st_ino`. The route's walk by name no longer finds it, so the document freezes, as on Windows. | [run L18] |
| Replace by rename (atomic save) | A new `st_ino`, so "changed on disk". | [run L18] |
| Delete, then create at the same name | `st_ino` was reused 20 times in 20 on overlayfs, and 0 times in 20 on tmpfs. `(st_dev, st_ino)` alone cannot tell such a replacement. | [run L18] |

So POSIX identity adds the birth time where the file system gives it:

- Linux: `statx` with `STATX_BTIME`, which a file system may leave out [doc D4].
- macOS: `st_birthtimespec` [doc D11].

The existing size and modified-time baseline (`doc.rs:190-203`) and the chunk hashes (`store.rs:504-522`) still apply.

**Saved-session format.** The validator accepts only `^[0-9a-f]{16}-[0-9a-f]{32}$`, and an invalid identity discards the whole saved session (`app/shared/session.ts:33`, `:47`). So the POSIX identity keeps that shape: `{A:016x}-{st_ino:016x}{birth:016x}`, with birth in nanoseconds since the epoch, or zero when absent. `A` is zero, as OP4 decided. A session never moves between machines in normal use; if one did, the identity would not match, and the root would ask for Locate…, the safe outcome.

**Volume and subvolume roots.** A root that is itself a volume or subvolume root has a fixed inode number:

| Root | Inode number | Timestamps | How known |
|---|---|---|---|
| ext4 volume root | 2 | yes | [doc D22] |
| FAT volume root | 1 | none: the root's times are set to zero | [doc D22] |
| btrfs subvolume root | 256 | yes | [doc D22] |

For such a root, only the birth time tells two volumes at the same mount path apart, and a FAT root has none. OP4 weighs this.

**What restore checks on POSIX.** The same flow as W19, in four steps:

1. The launch test of §3.5 (2), which touches nothing remote.
2. Re-capture with the capture walk of §3.3, not by a by-path open.
3. Compare identity. A mismatch gives "Folder changed · select it again using Locate…".
4. Reopen folder tabs by names under the root.

Manual tabs reopen through the same table-tested walk from `/`, following symlinks as a manual open does, and then become manual documents. Link-reached tabs come back unopened.

**Hosted-runner test.** On both runners:

- Add a root, save the session, then replace the folder at its path. Restore must say "Folder changed".
- A renamed-away root must say "Folder not found".

### 3.5 Network and FUSE mounts

There are two jobs. Capture must never give a capability on a network or FUSE file system (W10, W21). Launch, the live-tail poll and a manual document's later checks must never touch a network path without a click (W22, W26).

**The mount table.**

- **Linux:** `/proc/self/mountinfo`. Field 5 is the mount point, relative to the process's root, and field 9, after the `-` separator, is the type [doc D21]. Names carry octal escapes such as `\040` for a space [run L28] [doc D21].
- **macOS:** `getfsstat(…, MNT_NOWAIT)`. It lists all mounted file systems [doc D12] and returns what the kernel holds without asking any file system [doc D12]. Each entry gives `f_mntonname`, `f_fstypename` and `f_flags`.

Reading `mountinfo` asks no file system anything. The only file-system code `show_mountinfo` calls is each file system's `show_*` hooks (`fs/proc_namespace.c:135-195`). NFS's and CIFS's hooks format state held in memory and send nothing (`fs/nfs/super.c:550-639`, `fs/smb/client/cifsfs.c:518-720`) [doc D28: read, not run].

**When it is read.** The table is read again at the start of every walk, every listing page, every capture, every restore step and every launch test. A walk keeps it for its own steps only.

`/proc/self/mounts` is pollable, signalling a change with `POLLPRI` [doc D21], and `mountinfo` polls the same way: both files use `mounts_poll` (`fs/proc_namespace.c:330`, `:339`) [doc D28]. So an implementation may keep the table until that signal.

**What a stale table costs.** A mount made between the read and a step is reached by that step's lookup once, on that file system's server. The backstops of §3.1 then refuse it. On Linux, an automount trigger fires during that lookup [doc D23]. Such a mount does not need privilege:

- FUSE, on both systems;
- on macOS, a network share or a disk image mounted by the user on a folder they own;
- on Linux, a desktop user's mount through udisks.

The macOS and udisks cases are [not confirmed: mount each as an ordinary user]. The backstops refuse every one of them all the same.

**Automount points.** An automount point is in the table: as an autofs mount at the trigger directory itself (for a direct map such as `x-systemd.automount`), or at the map's root (an indirect map such as macOS `/home` and `/Network/Servers` [doc D17]). The table test refuses it as a mount point, so no lookup below it runs. The macOS `/net -hosts` line, under which a lookup of a host name would mount that host, is commented out [doc D17]. On Linux the same map is a distribution choice.

**(1) Capture: the local allowlist.** Only listed local types may hold a capability. Every other type is refused, network and FUSE types included, and so are pseudo file systems whose files look regular, such as proc and sysfs [run L17].

The test runs at two points:

- before the capture walk crosses into a mount, on the table's type name;
- after each directory open and on the source handle, on `fstatfs`: `f_type` on Linux, `f_flags` `MNT_LOCAL` and `f_fstypename` on macOS [doc D12].

The lists are in OP9:

- **Linux:** `f_type` values and mountinfo type names [doc D22] [doc D24].
- **macOS:** both `MNT_LOCAL` and an allowlisted type name are required, and either alone fails. A type not on the list is refused even if it reports `MNT_LOCAL`. The names are [not confirmed: read them with `mount` on a Mac].

The network types the statfs(2) man page lists fail the allowlist, and so do these, which it omits [doc D22]:

- Ceph, `0x00c36400`;
- kAFS, `0x6B414653`;
- GFS2, `0x01161970`;
- vboxsf, `0x786f4256`.

fuse, fuseblk and virtiofs all report `FUSE_SUPER_MAGIC`, `0x65735546` [doc D22], and are not on the list (OP5).

A refused capture says "local links are off · ‹folder› is on a file system Typose doesn't treat as local". The Windows wording is "the source drive is not a proved local disk" (`local.rs:441`).

After capture, no walk can leave the root's mount (§3.1), so a root on a local file system never reaches another one. This matches W10's comment that only the explicit manual-open phase proves locality (`local.rs:420`).

**(2) The launch test.** This replaces `store::network`, which returns false on Unix today. It touches nothing on a share:

1. Read the mount table.
2. Walk the path lexically from `/`. Before any call on `prefix/next`, look it up in the table. A mount point whose type is not on the allowlist means network: stop.
3. Otherwise `lstat` `prefix/next`. It now lies on a listed local file system, whether it is that system's own mount point or a name inside it.
4. If it is a symlink, `readlink` it and splice the target in, at most 32 times, as `store.rs:202` allows. Each spliced component gets the same table test.

This follows links, as Windows' `network()` has since #153 (OP8). A network answer leaves the tab or root unopened at launch with W22's words, "Not opened at launch" and Retry, and the live-tail poll skips it.

**(3) A manual document's later checks.** Today a POSIX manual document's identity check stats its path by name (`doc.rs:614`, `:68-73`); `route_refusal` does nothing on Unix (`store.rs:187-191`). The rule makes the check a table-tested walk from `/`, as at restore.

- **At open**, the core records, from the table, every mount point on the opened path, from `/` down to the file's own mount.
- **A later check** may cross exactly those mounts, or listed local ones.
- **Anything else** freezes the document: "changed on disk: now on a network file system".

Recording one mount is not enough. A network home reached by an automounter crosses two: the autofs mount at the map's root, then the NFS or SMB mount below it. macOS's default automounter map lists `/Network/Servers` this way [doc D17]. With only the deepest recorded, its first check would freeze it.

A document the user opened on a network mount keeps working, as a Windows manual open of a share does, and the live-tail poll skips it (W22).

**This reverses a recorded behaviour on macOS and Linux.** Today only Windows skips network paths on the live-tail timer (design brief `:684`). On the other systems, tech design Z95 records that "a network mount can't be told from a local one and is checked like a local file" (tech design `:106`). The rule above skips them; the maintainer decided on 2026-11-30 to change Z95's POSIX half (OP10).

**Hosted-runner test.**

- On Linux, the table and `f_type` checks run against `/proc`, which capture must refuse [run L17].
- A runner has no NFS or SMB server, so a unit test feeds (2) and (3) a fixed table and asserts their answers.
- A tmpfs mounted inside a root must be refused by the table test before any stat: the test traces the calls.

### 3.6 Dataless files (macOS)

**Rule.** At core-host start, before any open, Typose calls

`setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS, IOPOL_MATERIALIZE_DATALESS_FILES_OFF)` [doc D8].

- **Why set it.** The man page gives OFF as the system default for a process left at DEFAULT, but new processes inherit their parent's policy [doc D9]. What Typose inherits from Finder or `open` is [not confirmed: read `getiopolicy_np` at start on a Mac]. Setting OFF removes the question.
- **Its effect.** A read of a dataless file then fails with `EDEADLK` [doc D10]. An open through a dataless directory fails the same way [doc D6].
- **Refusing first.** `st_flags & SF_DATALESS` on `fstat` [doc D11] refuses such a file before any read.
- **Availability.** The policy type is in xnu-6153 and not in xnu-4903 [doc D8]. Electron 45 supports macOS 13 and later [doc D19], so the call exists on every supported Mac.

**Fallback.** If the call returns −1 (`EINVAL` per [doc D9]), this run turns off local links, folder roots and local images, with the reason in the UI. Manual opens then check `SF_DATALESS` on the handle before every read. One limit remains: a file evicted between that check and the read may still download.

**What the user sees.** "Not downloaded · ‹name› is stored in the cloud. Download it in Finder, then Retry." OP6 decides whether a manual open offers a Download button.

Windows parity: routes refuse placeholders (W14). A Windows manual open passes no no-recall flag (`store.rs:418-423`). Whether that downloads a placeholder is [not confirmed: open an evicted OneDrive file through `Document::open`].

**Hosted-runner test.** A macOS unit test asserts that the call succeeds and that `getiopolicy_np` then reads back OFF. A real dataless file needs a File Provider, so that case stays a manual check on a Mac [not confirmed: whether a hosted runner can evict a file].

### 3.7 FIFOs, sockets and devices

**Rule.** Typose never opens a non-regular file.

- **Walk leaf.** `fstatat(AT_SYMLINK_NOFOLLOW)` must say `S_ISREG` before any open. It sees a FIFO without opening it [run L12] [run L30]. Then the open of §3.1 runs, and `fstat` is compared with the `fstatat`.
- **`O_NONBLOCK`.** A FIFO swapped in afterwards opens at once [run L13] [run L30], where a plain open blocks [run L14]. The `fstat` then refuses it.
- **Sockets.** An open of a socket fails: Linux with `ENXIO` [run L15] [run L31] [doc D1], macOS with `EOPNOTSUPP` [doc D26].
- **`O_NOCTTY`.** A terminal swapped in cannot become the controlling terminal [doc D1].
- **Directory steps.** They open with `O_DIRECTORY` and no `O_NONBLOCK`. A FIFO or device named there fails with `ENOTDIR` at once, without blocking: Linux [run L33], macOS [doc D26].

**Devices in the window.** Planting a device node needs `mknod`, which an ordinary user cannot do [run L16]. The other route is a hard link from `/dev`, and that fails with `EXDEV` across file systems [run L16]. A race in a user-writable tree therefore needs privilege. Linux `O_PATH` (open, check, then reopen) would close even that window [doc D1]. It is not proposed: xnu's `fcntl.h` defines no `O_PATH` [doc D5].

**Manual opens.** They use the same flags but follow symlinks, because a manual open is the user's choice, as on Windows. Today `store.rs:141-142` stats the path and `store.rs:409-416` opens it with `O_NONBLOCK`; `O_NOCTTY` is not among the flags `store.rs:413` passes. The rule adds it.

**What the user sees.** Today's words stay for every non-regular type: "a folder" or "not a regular file" (`store.rs:143`). The card reads "Can't open ‹path› · refused: not a regular file" (`e2e/open-paths.e2e.ts:157`).

**Hosted-runner test.** `core/typose-core/src/doc.rs:1571-1585` already pins the manual FIFO case. New walk tests cover a FIFO, a bound `AF_UNIX` socket and `/dev/null` reached by an absolute link. All are refused and nothing blocks. On Linux an ordinary user can make the FIFO and socket [run L30] [run L31]; on the macOS runner [not confirmed: one dispatched run].

### 3.8 macOS privacy prompts (TCC)

**The facts.** Desktop, Documents, Downloads, iCloud Drive, network volumes and removable volumes need the user's consent [doc D15]. A refusal by these protections fails with `EPERM`. One by BSD permissions or ACLs fails with `EACCES` [doc D16].

**Today.** Rust maps both to `PermissionDenied` [doc D18]. The napi layer turns that into `Code::PermissionDenied` (`core/typose-node/src/lib.rs:72`). The card says "Can't read ‹path› · permission denied", with Retry (`app/renderer/card.ts:182-183`).

**Rule.** On macOS, an open, read or `opendir` that fails with `EPERM` is reported as a privacy refusal, through a new code that carries the raw errno across napi:

"macOS didn't allow Typose to open ‹folder› · allow it in System Settings › Privacy & Security › Files and Folders, then Retry."

The other cases keep today's words:

- `EACCES`: "permission denied" (Linux `EPERM` too).
- `ENOENT`: "File not found at ‹path›", with Locate….

**Not confirmed.**

- Whether the prompt blocks the open until the user answers [not confirmed: run on a Mac].
- Whether it names Typose when the core host, a child process, makes the access [not confirmed: run on a Mac].
- Whether choosing a file in the open panel grants access without a prompt; the Apple page above does not say [not confirmed: run on a Mac].
- Whether reading another app's data container (`~/Library/Containers/…`) prompts "would like to access data from other apps" on macOS 14 and later. An Apple Developer Forums thread reports it, with a Developer Technical Support reply that such access is granted per process; it is not Apple documentation [doc D27] [not confirmed: one run on a Mac].

**Prompts nobody clicked for.** Images load without a click. A Markdown file in `~/Desktop` with an image under `~/Documents` would raise a Documents prompt at render. OP7 decides.

**Hosted-runner test.** Only the errno-to-message mapping, as a unit test. Granting or denying consent on a hosted runner is [not confirmed: likely impossible without a configuration profile]. The rest is a manual check on a Mac.

### 3.9 An absolute path opens only inside an open root

**Windows today.** The brief's rule does not hold in full:

- **A leading `/`** is root-relative, and only from a source in a folder (`dispatch.ts:1445-1446`, W6).
- **An absolute file path** in a link or image must be `file:///X:/…` (`local-target.ts:27-31`).
  - From every source, a file opened by itself or one in a folder, it opens only inside an open root, by this section's rule: the longest root whose selected path holds it picks the candidate, the walk from that root's handle decides, and the document it opens is scoped to that root (`local.rs:132-135`, `local/folder.rs:249-273`). The host passes the roots open at the click (`dispatch.ts:343`).
  - Inside no root it is refused with "Not inside an open folder · add its folder to open it". From a manual source it once named any file on the source's drive; the test that opened `c:/else/next.md` now asserts that refusal (`local.rs`, `an_absolute_link_opens_only_inside_an_open_folder_from_any_source`).
  - A source in a folder reaches another open root this way.
- **`~`** is an ordinary name; W4 does not refuse it. `~/x.md` resolves to `‹source folder›\~\x.md`.
- **A root opened later** reaches a link at its next click. An image is resolved when its document is drawn, so a root opened later reaches it at the next Reload. A document's own scope still changes only at open or Reload (W31).
- **Quick-open picks** still open by path (§3.10), and a root that has moved is not detected: Windows has no check of a root's current path.

**Rule.** It covers links, images, tool-call paths and quick-open picks alike; OP2 decides whether Windows changes to match.

An absolute path is any of these:

- a POSIX `file:///…` URL in a link or an image;
- an absolute tool-call path (§4);
- a quick-open pick (§3.10).

The path is first normalised lexically (§3.2). Then:

1. **The candidate root.** The path picks a root if it lies byte for byte below either of that root's two strings: the selected path or the handle's own path (§3.3). The longest match over all roots wins. A tool-call path recorded as `/tmp/p/a.md` therefore matches a root selected as `/tmp/p` whose handle path is `/private/tmp/p`.
   - A root's strings are fixed at capture, so a root takes part only while its fd's current path, read at each walk (§3.1), still equals its handle string.
   - A root that has moved picks nothing. It says "Folder moved · select it again using Locate…", so a path under its old location never routes into the folder at its new place.
2. **The walk.** The rest of the path is walked from that root's held fd (§3.1), and must reach a regular file. The strings only pick a candidate; the walk decides membership, as `folder.rs:136` says of Windows: "A pathname is only a membership candidate".
3. **Scope.** The document it opens is scoped to that root, as W31 scopes a bound document. The sidebar shows the root's selected path.

| Case | Result |
|---|---|
| Inside an open root | Opens through that root. |
| Inside no root | Refused: "Not inside an open folder · add its folder to open it". This wording is new. |
| A root opened later | The roots open at the moment of the click decide. A root added later works from then on, with no Reload. W31's binding at open time is unchanged for a document's own scope. |
| `~`, `~user` | Never expanded. Neither is absolute: in a Markdown link, `~` is a relative name, resolved against the source's folder; a tool-call path starting with `~` is refused. |
| Inside by string, outside by walk | The walk refuses a symlink or mount on the way (§3.1). A hard link is accepted (§3.1). |

Relative links are unchanged: they use the source's capability (§3.3, OP1). macOS and Linux differ here only as §3.2 says, in the case fallback below the root.

**Code a POSIX `file:///…` link or image needs.**

- **The host** accepts only `file:///X:/` (`app/core-host/local-target.ts:27`). Its decoded-path check reads a leading separator as root-relative (`local-target.ts:11-12`, `dispatch.ts:1445-1446`). On POSIX a `file:///home/…` URL decodes to `/home/…`, so the host must pass it on as an absolute path, a kind of its own, never as root-relative.
- **The sanitizer** keeps an image's `file:` source only in the `file:///X:/` form (`core/typose-core/src/sanitize.rs:238-244`). It must keep `file:///` followed by an absolute POSIX path too. A link's `file:` href already stays as inert data for the host to classify (`sanitize.rs:227-231`).

**Hosted-runner test.** Unit tests on both runners:

- an absolute path inside a root, inside none, and under a root added after the source opened;
- a path under the selected string, and a path under the handle string;
- a path starting with `~`, and one through a symlink inside the root.

Each asserts its outcome from the table above.

### 3.10 Folder listings and quick-open picks

This replaces W29 and W30 on POSIX.

**The scan.** A listing reaches its directory by the walk of §3.1. It then opens `openat(walked fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)`, as §3.2's fallback does. It never re-opens the directory by name, where a swap could list a folder outside the root. The open needs read permission; an unreadable folder lists as unreadable, as quick open already says on Windows ("1 unreadable folder skipped", `e2e/workspace-controls.e2e.ts:267`). It reads that fresh fd with `fdopendir` and `readdir`, never a `dup` of a held fd [run L29]. Bounds stay W29's: 4,096 nodes per root, 64 pending scans and 128 entries a page (`local/folder.rs:12-15`).

**Each entry, in order.**

1. Skip `.` and `..`, and names that fail W2 or W4, as W29 does (`local/folder.rs:384-386`). Also skip names that aren't UTF-8. Here the POSIX rule differs from Windows: there a name that isn't valid UTF-16 fails the whole listing page (`local/folder.rs:484`).
2. **Mount points.** If `dir/name` is a mount point in the table, the entry lists as unsupported, with nothing stat-ed or opened. A stat would be answered by the mounted file system [run L24], and `readdir`'s inode is the covered directory's [run L25] [doc D20].
3. **Kind.** It comes from `d_type`. When `d_type` is `DT_UNKNOWN`, which some file systems return [doc D20], it comes from `fstatat(dir, name, AT_SYMLINK_NOFOLLOW)`.
   - `DT_LNK`, `DT_FIFO`, `DT_SOCK`, `DT_CHR` and `DT_BLK` list as unsupported and are never walked.
   - `DT_DIR` lists as a directory.
   - `DT_REG` lists as a file if its extension is on the supported list (`local/folder.rs:204-212`), and as unsupported otherwise.
4. **macOS flags.** A regular entry's `st_flags` come from `fstatat`. `SF_DATALESS` makes it unsupported [doc D11]. `UF_HIDDEN` makes it hidden [doc D11]. Whether that `fstatat` itself can start a download is [not confirmed: stat an evicted iCloud file on a Mac].
5. **Hidden.** A leading dot, on both systems, plus `UF_HIDDEN` on macOS. It replaces Windows' HIDDEN attribute (`local/folder.rs:387-390`).

**The listed identity.** For each entry the scan keeps `(st_dev, st_ino)` and the birth time where given, from `fstatat(AT_SYMLINK_NOFOLLOW)` on the entry. That is one stat per entry, where Windows gets the file id from the enumeration (`local/folder.rs:445-500`).

`readdir`'s `d_ino` is not used. It equalled `st_ino` for every plain file tried on overlayfs and tmpfs [run L26], but at a mount point it names the covered directory [run L25] [doc D20], and the identity must be the one the walk will reach.

It is compared at three points:

- **When the entry opens or expands.** The walk reaches the node, and its `fstat` must give the same identity, or "folder entry changed; refresh the folder" (W30's words).
- **When a listing meets the name again.** A node is reused only when its path and identity both match, as `local/folder.rs:408-410` does.
- **When a quick-open pick opens** (below).

**Quick-open picks.** On Windows, a pick opens by absolute path as a manual record (Z90, tech design `:101`; `app/renderer/App.tsx:882`). The POSIX equivalent would be a by-path open that follows symlinks (§3.7), so on POSIX a pick does not open by path. It opens through a root's held fd, by §3.9's walk, refusing symlinks and mount points.

- **Which root.** The root the pick was listed under, not §3.9's longest match. The quick-open index walks one sidebar root at a time (`app/renderer/workspace-search.ts:11`), so each pick belongs to exactly one root. A longest match could instead pick a root nested inside it, which would scope the document differently from the result the user chose. So a pick must carry that sidebar root's id. Today its `ref` names the scratch root instead (`workspace-search.ts:4`, `:20`).
- **No scratch root.** The index walks with its own scratch root, which it releases when the walk ends (`app/renderer/workspace-search.ts:10-13`). The pick therefore goes through the sidebar root with the same id. If that root has been removed, or has moved (§3.9), the pick is refused.
- **Identity.** Each pick carries the `(st_dev, st_ino, birth)` the scan recorded for it. When it opens, the walk's `fstat` must give that identity, or "folder entry changed; refresh the folder".
- **Scope.** The document is scoped to that root, like a sidebar entry.

Windows keeps Z90 unless OP2 extends this rule to it.

**Hosted-runner test.** On both runners, list a folder holding a file, a symlink, a FIFO, a socket, a dotfile, an execute-only folder and a tmpfs mount point (Linux, under sudo). Assert each entry's kind, and that no stat touches the mount point. Replace a file after listing and assert "folder entry changed". A pick whose file was swapped for a symlink must be refused.

## 4. What tool-call path links need from this

These are the rules that bind tool-call path links on Windows today, so the feature can be built before the POSIX implementation exists.

1. **A transcript has no capability.** Capture runs only for Markdown (`doc.rs:249`), and link resolution requires a Markdown source (`doc.rs:463-465`, `lib.rs:937-939`). Tool-call links therefore need a resolve path that does not use the source's capability. It must go through open roots, as `Folder::bind` does for manual files (`folder.rs:292-310`):
   - the same drive;
   - W5's normalisation;
   - W6's ASCII case-insensitive prefix;
   - then W13–W14 from the root's handle.
2. **Absolute paths open only inside an open root (§3.9).** A relative tool-call path needs an absolute base, and the result must pass the same test. Trusting a working directory recorded in the file widens nothing only because the joined path is tested again.
3. **A tool-call path is a literal OS path, not an href.** W1 is a Windows href parser and does not apply as it stands.
   - **No decoding.** No percent-decoding and no `?`/`#` rule: decoding would turn a real `a%20b.md` into `a b.md`, a different file (`local-target.ts:25-35`).
   - **Line suffix.** A trailing `:line` or `:line:col` is stripped first; W4 would otherwise refuse the `:` (`local.rs:285`). Stripping can turn a real POSIX name such as `notes:12` into another file, `notes`. So a link whose suffix was stripped shows the target it will open, without the suffix, before the click opens it.
   - **No `..`.** A tool-call path containing a `..` component is refused, not resolved. The tool ran against the real file system, where a `..` after a symlinked component climbs from the link's target. Typose resolves `..` lexically (W5), so it would open a different file than the one the tool touched. Showing the resolved path instead would still put that wrong file one click away.
   - **Characters.** Then the character and name checks of `local-target.ts:10` and `:16-20` apply, but not its rooted rule (`:11-12`), and then W2–W4.
   - **Absolute form.** Then W5's normaliser runs on the OS's own absolute form: `X:\` or `X:/` on Windows, `/` on POSIX. A leading `/` is absolute here, never root-relative as in a link (design brief `:289`).
   - **Backslash.** On POSIX a path containing `\` is refused, not split. W5 and W6 split on `\` (`local.rs:215`, `:304`), but on POSIX it is a name character [run L20], so splitting would name a different file.
   - **Other OS.** A path in the other system's form is inert: `/…` on Windows, `C:\…` on POSIX. UNC and device forms are inert (W3, W20).
4. **Formats.** Links, folder entries and tool-call paths open one list of types (`supported`, `local/folder.rs`), a script among them, as text. A link to any other local file resolves to the hand-off sheet, with only a path: the executable sheet for a program or script (`dispatch.ts`, `resolve`).
5. **A tool-call link's document is local-only and scoped to its root (W15, W31).** It never falls back to its path, and after a restart it asks for reselection (W19).
6. **No network check of its own.** The root's capture already proved the volume local (W10, W28).
7. **Nothing at render.** A tool-call path opens or probes nothing until it is clicked. An unresolvable link is marked after a failed click, as links are today (design brief `:939`, `:989`).
8. **Roots are matched at the click** (§3.9), so a root added later works without reopening the transcript.

## 5. Decisions

- [x] **OP1. What replaces the drive capability for manual opens on POSIX (§3.3).**
  - **Decided 2026-11-30: (d).**
  - (a) *The source's mount.* Parity with Windows' drive. It costs a mount-root lookup, and on macOS a firmlink question (§3.3). On a single-partition Linux install it means `/`, so a manual Markdown file's links and images reach `/etc` and other users' world-readable home folders. Windows' default profile permissions usually keep other users' folders closed [not confirmed: read another user's profile ACL on Windows].
  - (b) *The source's own folder and below.* Simplest. `../x` links from a manually opened file break unless its folder's parent is a root.
  - (c) *No capability outside a root.* Strictest. Every link from a manual file breaks until its folder is added.
  - (d) *The source's mount, but never above the user's home folder when the source is under it.* It keeps `../` links working within the home folder, and keeps manual files under it out of `/etc` and other users' homes. Files outside the home folder get (a). "Under" compares handle paths: the source's against the home folder's own (§3.3), never the `getpwuid_r` string. Where `/home` is a symlink, the string would never match, and (d) would silently become (a).
  - **Recommendation:** (d). Links keep working as on Windows for the common case, without the reach (a) has on a one-partition install.
- [x] **OP2. Absolute paths: which roots count, and does Windows change (§3.9).**
  - **Decided 2026-11-30: (a).**
  - The Windows change for links and images is built (§3.9's "Windows today"); this decision is the rule. Quick-open picks on Windows still open by path.
  - (a) *Any open root, for every source, on every OS.* Windows narrows: a manual source loses `file:///C:/…` anywhere on its drive, images included, and a folder source gains other roots. Users would read about it in the link's own refusal ("Not inside an open folder · add its folder to open it") and in the release's `CHANGELOG.md` entry, which is its notes (`docs/release-checklist.md:8`). It costs one Windows PR to a security rule. Whether quick-open picks on Windows also move from Z90's by-path open to §3.10's walk through their root belongs here too.
  - (b) *Any open root on POSIX only.* Windows keeps today's rule, and the two systems differ.
  - (c) *The source's own root or mount, as Windows does today.* Tool-call paths from a transcript outside a root never open.
  - **Recommendation:** (a). One rule for every OS and for tool-call links, and the drive-wide `file:` reach goes away. Picks on Windows can follow later.
- [x] **OP3. A symlink above the capture point (§3.3).**
  - **Decided 2026-11-30: (a).**
  - (a) *Follow it at capture*, by the capture walk's own `readlinkat` and splice, with the table test at every step. macOS `/tmp` and `/var`, and a symlinked `/home`, then work as roots and sources. POSIX then differs from Windows. Restore re-captures with the same walk, never by a by-path open after a separate test.
  - (b) *Refuse, as Windows does for a junction.* Roots and Markdown links under such paths never work.
  - **Recommendation:** (a). The follow happens only in the capture walk, and every later walk refuses links.
- [x] **OP4. The POSIX root identity (§3.4).** Both options keep the existing 16-32 hex shape, so the validator does not change.
  - **Decided 2026-11-30: (b).**
  - (a) *`st_dev`, then `st_ino` and birth time.* The closest analog. If device numbers change across reboots, it causes a spurious "Folder changed · Locate…" [not confirmed: how often they change on macOS]. btrfs gives each subvolume its own device number [doc D22], one more source of change.
  - (b) *Zero, then `st_ino` and birth time.* Never spurious after a reboot. It mistakes a new folder at the same path for the old one only if its inode number and birth time both match, or, where birth time is absent, its inode number alone. That is likely for a root that is a volume or subvolume root, whose inode number is fixed: ext4 2, FAT 1, a btrfs subvolume 256. A FAT root has no timestamps at all, so any FAT volume mounted at that path matches [doc D22]. A false "same" grants the sidebar's read-only listing and opening of whatever now sits at the remembered path.
  - **Recommendation:** (b). A false "changed" costs a Locate on every affected reboot. A false "same" needs another volume at the exact path the user chose, and grants only read access to it.
- [x] **OP5. FUSE mounts (§3.5).**
  - **Decided 2026-11-30: (a).**
  - (a) *Not local.* No capability, and not opened at launch. Every FUSE mount loses roots and links: fuse, fuseblk and virtiofs all report `FUSE_SUPER_MAGIC` [doc D22]. That includes local encryption overlays, `ntfs-3g` volumes and virtiofs shares [not confirmed: which drives each distribution mounts through fuseblk].
  - (b) *Local.* A FUSE server may hang reads, see every access, or reach the network (sshfs), and Typose cannot tell which.
  - **Recommendation:** (a).
- [x] **OP6. A dataless file on a manual open (§3.6).**
  - **Decided 2026-11-30: (a).**
  - (a) *Refuse, and say so.* The user downloads it in Finder. POSIX is then stricter than a Windows manual open.
  - (b) *A Download button.* It runs one read on one thread with the policy ON at thread scope [doc D9]. It costs a separate read path and a progress state.
  - **Recommendation:** (a) now, (b) only if users ask.
- [x] **OP7. Privacy prompts raised by images (§3.8).**
  - **Decided 2026-11-30: (b).**
  - (a) *Allow.* An image under another protected folder raises a system prompt at render, which nobody clicked for.
  - (b) *Refuse an image* whose path lies under a protected location other than the source's own, with "Image not loaded · in a protected folder". The locations are Desktop, Documents, Downloads, iCloud Drive and, if the run in §3.8 confirms the prompt, other apps' containers under `~/Library/Containers` [doc D27]. It costs a lexical check against those paths.
  - **Recommendation:** (b). A document should not be able to make macOS ask the user for access.
- [x] **OP8. Windows: links to shares at restore and in later checks (§2.5, W22, W26).** The maintainer decided this point on 2026-11-30, choosing option (a); it was fixed on `main` by #153 on 2026-11-30. That change ends the route walk at a link whose target is a share, before anything on the share is queried, makes `store::network` follow the links on a path's local part, and removes the brief's exception sentences.
  - **Decided 2026-11-30: (a).**
  - **The restore half was open.** At `9b54177`, `store::network` judged UNC and drive mappings only (`store.rs:238-254`), and W24 resolved links as text, reading the attributes along the path a link leads to (`store.rs:388`). So restoring a manual tab whose path passed through a link to a share would have reached the share at launch. This came from reading the code.
  - **The live-tail half was already decided.** Design brief `:325` and `:684` accepted, until #153, that a file whose path reaches a share through a link is checked about once a second.
  - (a) *In `route_refusal`, refuse a link whose target is a share before anything touches the target*, at restore and in every later identity check (W26). This also retires the `:325` exception: such files freeze instead of following. It costs one small Windows PR to a security path.
  - (b) *Leave it.* Restore keeps the gap, and the exception stays.
  - **Recommendation:** (a). It brings Windows in line with the POSIX rule in §3.5.
- [x] **OP9. The local file-system allowlist (§3.5).** Only these types may hold a capability; every other type is refused.
  - **Decided 2026-11-30: (a).**

  | File system | Linux `f_type` | Linux mountinfo type | How known |
  |---|---|---|---|
  | ext2, ext3, ext4 | `0xEF53` | `ext2`, `ext3`, `ext4` | [doc D22] |
  | xfs | `0x58465342` | `xfs` | [doc D22] |
  | btrfs | `0x9123683E` | `btrfs` | [doc D22] |
  | f2fs | `0xF2F52010` | `f2fs` | [doc D22] |
  | bcachefs | `0xca451a4e` | `bcachefs` | [doc D22] |
  | tmpfs | `0x01021994` | `tmpfs` | [doc D22] [run L17] |
  | vfat, msdos | `0x4d44` | `vfat`, `msdos` | [doc D22] |
  | exfat (kernel driver) | `0x2011BAB0` | `exfat` | [doc D22] |
  | ntfs3 | `0x7366746e` | `ntfs3`, and its legacy name `ntfs` | [doc D22] |
  | ecryptfs | `0xf15f` | `ecryptfs` | [doc D22] |
  | hfsplus | `0x482b` | `hfsplus` | [doc D22] |
  | iso9660 | `0x9660` | `iso9660` | [doc D22] |
  | udf | `0x15013346` | `udf` | [doc D22] |
  | squashfs | `0x73717368` | `squashfs` | [doc D22] |
  | erofs | `0xE0F5E1E2` | `erofs` | [doc D22] |
  | overlay | `0x794c7630` | `overlay` | [doc D22] [run L17] |
  | zfs (out of tree) | `0x2fc12fc1` | `zfs` | [doc D24] |

  macOS requires both `MNT_LOCAL` [doc D12] and one of the type names `apfs`, `hfs`, `msdos`, `exfat`, `cd9660` and `udf` [not confirmed: read with `mount` on a Mac].
  - (a) *The list above.* Any local file system not on it (jfs, nilfs2, reiserfs and the like) loses roots and links until it is added. overlay passes on its own `f_type`, whatever file systems its layers sit on, and so does ecryptfs, whatever its lower file system.
  - (b) *A narrower list*, dropping overlay, tmpfs, squashfs and zfs. Container and live-session roots, and ZFS homes, lose roots.
  - (c) *A wider list.* Each addition is one more type whose locality is assumed.
  - **Recommendation:** (a).
- [x] **OP10. The live-tail poll on a network mount on macOS and Linux (§3.5).** Today's recorded behaviour polls it: only Windows skips network paths on the timer (design brief `:684`), and elsewhere "a network mount can't be told from a local one and is checked like a local file" (tech design `:106`, Z95).
  - **Decided 2026-11-30: (a).**
  - The change to Z95's POSIX half is itself a later pull request with its own review; this decision is the rule.
  - (a) *Skip it,* as Windows does, now that §3.5's mount table can tell a network mount from a local one. A file on a share stops following on its own and grows only on Retry or a read, as W22 does on Windows. Z95's POSIX half changes.
  - (b) *Keep polling it*, as Z95 records. The share is touched about once a second without a click, beyond the one exception `:325` accepted until #153.
  - **Recommendation:** (a). It applies the brief's no-click rule (`:324-325`) on every OS now that POSIX can tell.

## 6. Not covered

- **Hand-off on POSIX, beyond `pathRefusal`.** The executable bit (the design brief proposes striking it, `:987`), `.app` bundles as folders, and `xdg-open` behaviour.
- **Sandboxed packaging.** Mac App Store, Flatpak, Snap, security-scoped bookmarks and portals.
- **Linux security modules.** SELinux and AppArmor denials, which return `EACCES` and read as "permission denied".
- **Windows edge cases.** ReFS and Dev Drive specifics, and `\\wsl$` paths (UNC, so refused).
- **Performance.** Per-name walks, one stat per listed entry (§3.10), the case fallback's directory scan, and reading the mount table per operation.
- **Runs not made.** Nothing ran on macOS. Nothing ran on a real NFS, SMB, FUSE, autofs, btrfs or FAT mount, or on a kernel older than 6.6.

## Appendix A. Linux runs

**Setup.** Docker Desktop 29.5.2 on a Windows 11 host; kernel `6.6.114.1-microsoft-standard-WSL2`, x86_64. Image `python:3.13-slim`, digest `sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7`. Options: `--network none`, plus `--cap-add SYS_ADMIN` for the test mounts. Each probe is a Python `ctypes` script calling `openat`, `openat2` (syscall 437), `fstatat`, `statx`, `fstatfs` and `readdir`. All three ran on 2026-11-30. The first run made L1–L22, the second L23–L33, the third L34. Each ran as root, with the rows marked uid 1000 run in a child that dropped to uid 1000.

**Tree.** `root/` holds the entries below. `outside/` (first run) and `other/` (second run) sit beside `root/`.

- regular files;
- a symlink to a file outside, and a symlink to a directory outside;
- a hard link to a file outside;
- a FIFO and a bound socket, made by root (first run) and by uid 1000 (second run);
- an execute-only directory (second run);
- tmpfs mount points, one with a space in its name;
- a bind mount of `outside/`, and a file bind-mounted over `root/leaf.md`, both from the file system `root/` is on.

| Row | What | Result |
|---|---|---|
| L1 | `openat(root, link_file, O_NOFOLLOW)` | `ELOOP` |
| L2 | `openat(root, link_dir, O_DIRECTORY\|O_NOFOLLOW)` | `ENOTDIR` |
| L3 | `openat(root, "..", O_DIRECTORY)` | opens; lists `root`, `outside` |
| L4 | `openat2(root, "..", RESOLVE_BENEATH)` | `EXDEV` |
| L5 | `openat2(root, link_file, RESOLVE_NO_SYMLINKS)` | `ELOOP` |
| L6 | `openat2(root, tmpmnt, RESOLVE_NO_XDEV)` | `EXDEV` |
| L7 | `openat2(root, bindmnt, RESOLVE_NO_XDEV)`, same-fs bind | `EXDEV` |
| L8 | `openat2(root, sub, NO_XDEV\|NO_SYMLINKS\|BENEATH)` | opens |
| L9 | `st_dev` differs from the root's: `sub`, `tmpmnt`, `bindmnt` | false, true, false |
| L10 | `statx` `STATX_ATTR_MOUNT_ROOT`: `sub`, `tmpmnt`, `bindmnt` | supported; not set, set, set |
| L11 | `fstatat` of the hard link → file outside (stat only) | same `(st_dev, st_ino)`; `st_nlink` 2 |
| L12 | `fstatat(fifo, AT_SYMLINK_NOFOLLOW)`, as root | `S_ISFIFO`, nothing opened |
| L13 | `openat(fifo, O_NONBLOCK\|O_NOFOLLOW\|O_NOCTTY)`, as root | returns at once; `fstat` says FIFO |
| L14 | `openat(fifo)` without `O_NONBLOCK` | still blocked after 2 s |
| L15 | `openat` of a bound `AF_UNIX` socket, as root | `ENXIO` |
| L16 | `link("/dev/null", …)` into the tree, as root and as uid 1000; `mknod` of a char device as uid 1000 | `EXDEV`; `EPERM` |
| L17 | `fstatfs` `f_type`: `/`, tmpfs, `/proc`, `/sys`, the host share | `0x794c7630` (overlay), `0x1021994`, `0x9fa0`, `0x62656572`, `0x1021997` (9p); `mountinfo` lists each mount with its type |
| L18 | identity: rename; replace by rename; unlink then create, 20 times | same `st_ino`; new `st_ino`; reused 20/20 on overlayfs, 0/20 on tmpfs |
| L19 | `openat("readme.md")` beside `README.md`; NFC name beside a stored NFD name (overlayfs) | `ENOENT`; `ENOENT` |
| L20 | `pathconf` NAME_MAX, PATH_MAX; create a 256-byte and a 255-byte name; create `a\b:c<d>e\|f?g*h` | 255, 4096; `ENAMETOOLONG`, ok; ok |
| L21 | `readlink("/proc/self/fd/N")`, before and after `unlink` | the path; the path + " (deleted)" |
| L22 | uid 1000 opens a mode-000 file | `EACCES` |
| L23 | `openat` + `read` of the hard link | reads the outside file; same `(st_dev, st_ino)` |
| L24 | `fstatat(root, "mnt", AT_SYMLINK_NOFOLLOW)` on a tmpfs mount point | `st_dev` differs from the root's; `st_ino` 1 (the tmpfs root) |
| L25 | `readdir`'s `d_ino` for that mount point, against L24's `st_ino` | the covered directory's inode (5900 in the final run) against 1 |
| L26 | `d_ino == st_ino` for plain files, on overlayfs and on tmpfs | 3/3; 3/3 |
| L27 | a file bind-mounted over `root/leaf.md` from the same file system: `fstatat`; `openat` + `read`; `openat2(RESOLVE_NO_XDEV)`; `statx` `STATX_ATTR_MOUNT_ROOT` | `S_ISREG` with the root's `st_dev`; reads the other file; `EXDEV`; set |
| L28 | `mountinfo` entries under `root/` | `/work/root/mnt` tmpfs; `/work/root/sp\040ace` tmpfs; `/work/root/leaf.md` overlay |
| L29 | `fdopendir` + `readdir` over: a `dup` of the held root fd; another `dup`; a fresh `openat(root, ".")` | 8 entries; 0; 8 |
| L30 | uid 1000: `fstatat` of its own FIFO; `openat(O_NONBLOCK\|O_NOFOLLOW\|O_NOCTTY)` | FIFO; returns at once, `fstat` FIFO |
| L31 | uid 1000: `openat` of its own bound socket | `ENXIO` |
| L32 | uid 1000, execute-only directory: `openat(O_RDONLY\|O_DIRECTORY)`; `openat(O_PATH\|O_DIRECTORY)` then `openat` of a file through it; `openat2(O_PATH\|O_DIRECTORY, NO_XDEV\|NO_SYMLINKS\|BENEATH)` | `EACCES`; reads the file; opens |
| L33 | uid 1000: `openat` of its own FIFO with `O_DIRECTORY\|O_NOFOLLOW` and no `O_NONBLOCK`; `open("/dev/null", O_DIRECTORY)` | `ENOTDIR` at once; `ENOTDIR` |
| L34 | `link_dir → ../outside` in the root: `openat(link_dir, O_PATH\|O_DIRECTORY\|O_CLOEXEC)` then `openat` + `read` of `secret.md` through it; the same with `O_NOFOLLOW` added | reads the file outside the root; `ENOTDIR` |

## Appendix B. Sources

The xnu links are pinned to commit `f6217f891ac0bb64f3d375211650a4c1ff8ca1ea` of `apple-oss-distributions/xnu`. The Linux sources are at tag `v6.12` of `torvalds/linux` unless a row says otherwise.

- **D1.** Linux `open(2)`: `O_NOFOLLOW` (`ELOOP`), `O_NOCTTY`, `ENXIO` for a UNIX socket, `O_PATH`. https://man7.org/linux/man-pages/man2/open.2.html
- **D2.** Linux `openat2(2)`.
  - `RESOLVE_BENEATH`, `RESOLVE_NO_SYMLINKS`, `RESOLVE_NO_MAGICLINKS`.
  - `RESOLVE_NO_XDEV`: "including all bind mounts".
  - `EXDEV` and `ELOOP`.
  - First in Linux 5.6.

  https://man7.org/linux/man-pages/man2/openat2.2.html
- **D3.** Linux `statfs(2)`: the `f_type` constants (from `linux/magic.h`), and `f_fsid`'s unspecified contents. https://man7.org/linux/man-pages/man2/statfs.2.html
- **D4.** Linux `statx(2)`: `STATX_ATTR_MOUNT_ROOT` (5.8), `STATX_MNT_ID` (5.8), `STATX_BTIME` (may be absent from `stx_mask`). https://man7.org/linux/man-pages/man2/statx.2.html
- **D5.** xnu `bsd/sys/fcntl.h`. No `O_PATH` is defined. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/fcntl.h
  - `O_RESOLVE_BENEATH`, L130.
  - `O_NOFOLLOW_ANY`, L182.
  - `O_SEARCH`, `(O_EXEC | O_DIRECTORY)`, L187.
  - `F_GETPATH`, L303.
  - `F_GETPATH_NOFIRMLINK`, L370.
- **D6.** xnu `bsd/man/man2/open.2`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/open.2
  - `O_SEARCH`, L138.
  - `O_UNIQUE`, L161 and L267-270: the open fails if the file has more than one hard link.
  - `O_NOFOLLOW_ANY`, L252-257.
  - `O_RESOLVE_BENEATH`, L260-265.
  - `EDEADLK` for a dataless directory, L436-440.
  - `ENOTCAPABLE`, L496-503.
- **D7.** xnu release tags, `bsd/sys/fcntl.h` at each tag. https://github.com/apple-oss-distributions/xnu/tags
  - `O_NOFOLLOW_ANY` is absent at `xnu-6153.141.1` and present at `xnu-7195.50.7.100.1`.
  - `O_RESOLVE_BENEATH` is absent at `xnu-11215.81.4` and present at `xnu-11417.101.15`.
  - `O_SEARCH` is present at `xnu-8792.41.9`.
  - The macOS release each tag shipped in is [not confirmed: read Apple's open-source release index].
- **D8.** xnu `bsd/sys/resource.h`. Present at `xnu-6153.141.1`, absent at `xnu-4903.270.47`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/resource.h
  - `IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES`, L570.
  - `IOPOL_SCOPE_PROCESS`, L581.
  - `IOPOL_MATERIALIZE_DATALESS_FILES_OFF`, L601.
  - `setiopolicy_np`, L645.
- **D9.** xnu `bsd/man/man3/getiopolicy_np.3`, L128-151. A process at DEFAULT follows the system default, OFF. New processes inherit their parent's policy. Thread scope follows process scope at DEFAULT. Errors are `EINVAL`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man3/getiopolicy_np.3
- **D10.** xnu `bsd/man/man2/read.2`, L243-256: `ETIMEDOUT`, and `EDEADLK` for a dataless file the policy won't materialise. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/read.2
- **D11.** xnu `bsd/sys/stat.h`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/stat.h
  - In the 64-bit-inode `stat` macros: `st_birthtimespec`, L140; `st_flags`, L178.
  - `UF_HIDDEN`, L491-492.
  - `SF_DATALESS`, L520.
- **D12.** xnu mount headers and man page.
  - `bsd/sys/mount.h`: `f_flags` and `f_fstypename`, L121-123; `MNT_LOCAL`, L324; `MNT_AUTOMOUNTED`, L332; `MNT_NOWAIT`, L399. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/mount.h
  - `bsd/man/man2/getfsstat.2`: L55, information "about all mounted file systems"; L84-89, `MNT_NOWAIT` returns what the kernel holds. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/getfsstat.2
- **D13.** xnu limits and `pathconf` names.
  - `bsd/sys/syslimits.h`: `NAME_MAX` 255 bytes, L103; `PATH_MAX` 1024, L111. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/syslimits.h
  - `bsd/sys/unistd.h`: `_PC_CASE_SENSITIVE`, L154. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/unistd.h
- **D14.** Apple File System Guide, FAQ (archived). Case-insensitive is the default on macOS. APFS preserves case and normalisation, and is normalisation-insensitive since High Sierra. HFS+ stores the normalised form. https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/APFS_Guide/FAQ/FAQ.html
- **D15.** Apple Platform Security, "Controlling app access to files". Documents, Downloads, Desktop, iCloud Drive and network volumes need consent; so do removable volumes. https://support.apple.com/guide/security/controlling-app-access-to-files-secddd1d86a6/web
- **D16.** Apple Developer Forums, "On File System Permissions", by Apple Developer Technical Support. BSD permissions and ACLs fail with `EACCES`; other mechanisms, privacy protections among them, fail with `EPERM`. https://developer.apple.com/forums/thread/678819
- **D17.** Apple `autofs`, `files/auto_master`. `/net -hosts` is commented out; `/home` is `auto_home`; `/Network/Servers` is `-fstab`. https://github.com/apple-oss-distributions/autofs/blob/0e7cc99bb7bf0550e3030881958d8e3ccd75d7b4/files/auto_master
- **D18.** Rust 1.96.0 (this repository's toolchain), `library/std/src/sys/io/error/unix.rs`, L142: `EACCES` and `EPERM` both map to `PermissionDenied`. https://github.com/rust-lang/rust/blob/1.96.0/library/std/src/sys/io/error/unix.rs
- **D19.** Electron v45.3.2 (this repository's Electron), `README.md`, L39: "macOS (Ventura and up)". https://github.com/electron/electron/blob/v45.3.2/README.md
- **D20.** Linux `readdir(3)`. `d_type` may be `DT_UNKNOWN`, and only some file systems fill it. `d_ino` is the inode number in the file system that holds the directory, which differs from `stat`'s at a mount point. https://man7.org/linux/man-pages/man3/readdir.3.html
- **D21.** Linux mount tables.
  - `proc_pid_mountinfo(5)`: field 5 is the mount point, relative to the process's root; field 9, after the `-` separator, is the type. https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html
  - `getmntent(3)`: the octal escapes `\040`, `\011`, `\012` and `\\`. https://man7.org/linux/man-pages/man3/getmntent.3.html
  - `proc_pid_mounts(5)`: `/proc/pid/mounts` is pollable since Linux 2.6.15, and a mount change raises `POLLPRI`. https://man7.org/linux/man-pages/man5/proc_pid_mounts.5.html
- **D22.** Linux kernel sources at `v6.12`, under https://github.com/torvalds/linux/blob/v6.12/.
  - `include/uapi/linux/magic.h`, these lines: `AUTOFS_SUPER_MAGIC`, L8; `CEPH_SUPER_MAGIC`, L9; `TMPFS_MAGIC`, L18; `SQUASHFS_MAGIC`, L20; `EROFS_SUPER_MAGIC_V1`, L23; `EXT2_SUPER_MAGIC` and `EXT4_SUPER_MAGIC`, L24 and L27; `BTRFS_SUPER_MAGIC`, L28; `F2FS_SUPER_MAGIC`, L30; `ISOFS_SUPER_MAGIC`, L32; `XFS_SUPER_MAGIC`, L34; `OVERLAYFS_SUPER_MAGIC`, L38; `FUSE_SUPER_MAGIC`, L39; `BCACHEFS_SUPER_MAGIC`, L40; `MSDOS_SUPER_MAGIC`, L48; `EXFAT_SUPER_MAGIC`, L49; `AFS_FS_MAGIC` (kAFS), L56; `UDF_SUPER_MAGIC`, L101.
  - `fs/bcachefs/bcachefs_format.h:1084`: `BCACHEFS_STATFS_MAGIC` is `BCACHEFS_SUPER_MAGIC`.
  - `fs/ntfs3/super.c:1180`: `s_magic = 0x7366746e`, which `statfs` reports (`:668`). Its type names: `ntfs3`, L1794, and the legacy `ntfs`, L1814.
  - `include/uapi/linux/magic.h:21`: `ECRYPTFS_SUPER_MAGIC` `0xf15f`, set at `fs/ecryptfs/main.c:560`; the `ecryptfs` type, `main.c:623`.
  - `fs/hfsplus/super.c:322`: `f_type = HFSPLUS_SUPER_MAGIC`, `0x482b` (`fs/hfsplus/hfsplus_raw.h:25`).
  - `include/uapi/linux/gfs2_ondisk.h:16`: `GFS2_MAGIC`. `fs/vboxsf/super.c:22`: `VBOXSF_SUPER_MAGIC`.
  - `fs/fuse/inode.c`: `fuse_sb_defaults` sets `FUSE_SUPER_MAGIC` (L1572-1574), called from `fuse_fill_super_common` (L1706); the `fuseblk` type, L2011. `fs/fuse/virtio_fs.c`: it calls `fuse_fill_super_common` (L1580); the `virtiofs` type, L1749.
  - `fs/btrfs/inode.c:7872`: `btrfs_getattr` reports each subvolume's own anonymous device. `include/uapi/linux/btrfs_tree.h:118`: `BTRFS_FIRST_FREE_OBJECTID` 256, the subvolume root's inode (`fs/btrfs/inode.c:6408`).
  - `fs/ext4/ext4.h:316`: `EXT4_ROOT_INO` 2. `include/uapi/linux/msdos_fs.h:27`: `MSDOS_ROOT_INO` 1. `fs/fat/inode.c:1343-1344`: the FAT root's times are set to zero.
- **D23.** Linux `fs/namei.c` at `v6.6`: `__traverse_mounts` calls `follow_automount` (L1415); `handle_mounts` turns a jump into `EXDEV` under `LOOKUP_NO_XDEV` only after `traverse_mounts` returns (L1548-1550). https://github.com/torvalds/linux/blob/v6.6/fs/namei.c
- **D24.** OpenZFS `zfs-2.2.6`, `include/sys/fs/zfs.h:1339`: `ZFS_SUPER_MAGIC` `0x2fc12fc1`. https://github.com/openzfs/zfs/blob/zfs-2.2.6/include/sys/fs/zfs.h
- **D25.** Unicode `CaseFolding.txt`, version 18.0.0. Simple case folding uses statuses C and S. `00DF` (ß) and `FB01` (ﬁ) have only F (full) mappings, so simple folding leaves them unchanged. https://www.unicode.org/Public/UCD/latest/ucd/CaseFolding.txt
- **D26.** xnu `bsd/vfs/vfs_subr.c`: opening a socket returns `EOPNOTSUPP`, L8362-8363; `O_DIRECTORY` on a non-directory returns `ENOTDIR` first, L8358-8359. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/vfs/vfs_subr.c
- **D27.** Apple Developer Forums, thread 742147. On macOS 14 and later, reading another app's data container prompts "would like to access data from other apps", and a Developer Technical Support reply says that access is granted per process. Not Apple documentation. https://developer.apple.com/forums/thread/742147
- **D28.** Linux sources at `v6.6`, read, not run, under https://github.com/torvalds/linux/blob/v6.6/.
  - `fs/proc_namespace.c`:
    - `show_mountinfo`, L135-195: the only file-system code it calls is the `show_path`, `show_devname` and `show_options` hooks.
    - `/proc/pid/mounts` and `mountinfo` both set `.poll = mounts_poll`, L330 and L339.
  - `fs/nfs/super.c:550-639`: NFS's hooks print options, the server address under `rcu_read_lock`, and the path, all from memory.
  - `fs/smb/client/cifsfs.c:518-720`: CIFS's hooks print the source and options from the mount's in-memory context, and send nothing.
- **D29.** Fedora Silverblue documentation, `modules/ROOT/pages/technical-information.adoc`, L36: `/home` → `/var/home`. https://github.com/fedora-silverblue/silverblue-docs/blob/85d0cec778782412d07853525af2d8ef67ff21f5/modules/ROOT/pages/technical-information.adoc
