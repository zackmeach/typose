# Typose — POSIX capability spec (local-path rules on macOS and Linux)

**Status:** design only, for the maintainer's decision. It defines security rules, so it takes effect only once he approves it. Every open point is in §5.

**Base:** `main` at `4c23b59`. Every `file:line` below was read at that commit.

**How each POSIX claim is known.** Each one carries one of three marks:

- **[run L*n*]**: run on Linux, in a container; the row in Appendix A says what was run and what it printed.
- **[doc D*n*]**: documented; Appendix B gives the man page, header or vendor page, its URL and the symbol.
- **[not confirmed: …]**: neither run nor documented here; the note says what would confirm it.

No macOS claim is marked run: nothing here ran on a Mac.

## 1. Scope and the promise

A *capability* in Typose is a held directory handle plus a lexically normalised path under it. Every later open walks from that handle one name at a time, and never opens the display path. On Windows the handle is a drive root, captured when the user opens a Markdown file, or a folder the user added as a root (`core/typose-core/src/local.rs:1-2`, `core/typose-core/src/local/folder.rs:1`).

The design brief promises:

- "Every opened file is untrusted, including files written by your own agents." (`docs/superpowers/specs/2026-10-20-typose-design-brief.md:310`)
- A local link opens inside Typose "only if the target is a **regular file of a supported format**" (design brief `:313`).
- UNC paths and `smb://` URLs are never touched without a click, and device or special files are refused (design brief `:324-326`).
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
| W1 | Host decoding and shape. The href is percent-decoded once. An href with `?` or `#` is not a local target. The only URL form taken is `file:///X:/`. The host refuses `< > " \| ? *`, any `:` after a drive, two leading separators, a leading separator unless the source is in a folder, names ending in `.` or a space, and device names. | Double decoding, schemes, UNC, alternate data streams, names Win32 rewrites | `app/core-host/local-target.ts:9-36`; `app/core-host/dispatch.ts:1422-1423`, `:1598` | `app/core-host/local-target.test.ts:5-64` |
| W2 | Core bounds. The target must be non-empty, at most 32 KiB, with no control characters. `bounded` then allows at most `MAX_UNITS` = 32,767 UTF-16 units and `MAX_BYTES` = 98,301 bytes, and no U+0000–U+001F or `< > " \| ? *`. | Unbounded work; characters Windows reads differently | `core/typose-core/src/doc.rs:466-470`; `core/typose-core/src/local.rs:12-13`, `:249-257` | `core/typose-core/src/local.rs:610-644` |
| W3 | Namespace forms. Two leading separators in any mix are refused, and so are `\??\` and `/??/`. | UNC and NT device namespaces | `core/typose-core/src/local.rs:259-270` | `core/typose-core/src/local.rs:612-618`, `:930-940` |
| W4 | Components. A component may not be empty, end in `.` or a space, contain `:`, or exceed 255 UTF-16 units. Device stems are refused with any extension: `CON PRN AUX NUL CONIN$ CONOUT$ CLOCK$` and `COM`/`LPT` with 0–9, ¹, ² or ³. This is checked again at every walk step. | Win32 name rewriting, streams, device opens | `core/typose-core/src/local.rs:284-298`, `:469` | `core/typose-core/src/local.rs:622-628`, `:641` |
| W5 | Drive-scoped normalisation, for a manual source. `/` becomes `\`. Drive-relative `C:x` is refused, and so is another drive. `.` and empty names are dropped. `..` is resolved lexically and refused above the drive root. The result must name something below the root. | Escape from the drive; another volume | `core/typose-core/src/local.rs:300-357` | `core/typose-core/src/local.rs:595-608`, `:619-622`, `:630` |
| W6 | Folder-scoped normalisation, for a source inside an added folder. A leading separator means the folder root. A same-drive absolute path must be inside the folder, and `..` is refused above it. The containment test is an ASCII case-insensitive prefix plus `\`. | Escape from the selected folder | `core/typose-core/src/local.rs:201-247` | `core/typose-core/src/local.rs:821-827`; `core/typose-core/src/doc.rs:1714-1716` |
| W7 | Link rules in the core. The source must be Markdown, and the napi layer also requires this generation's build. The capability must exist. A link opens only md, markdown, txt, csv or tsv. Each resolve checks the source route again. A program or script link resolves to the executable sheet, with only a path. | Links from non-Markdown files; formats with no reader; launching programs | `core/typose-core/src/doc.rs:459-487`; `core/typose-node/src/lib.rs:935-944`; `app/core-host/dispatch.ts:1602` | `core/typose-core/src/doc.rs:1636-1640`, `:1714-1716`; `e2e/links.e2e.ts:37-40` |

### 2.2 Capture at a manual open

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W8 | A capability is captured only when the user opens a Markdown file manually. If capture fails, the document still opens, with no local links. | A capability from any other path | `core/typose-core/src/doc.rs:249`; `core/typose-core/src/local.rs:85-86` | `core/typose-core/src/doc.rs:1748-1765` |
| W9 | Capture checks the path lexically: Unicode, W2, W3, no drive-relative form. Then `std::path::absolute` (lexical), and a drive path is required. | Relative, device and network forms | `core/typose-core/src/local.rs:90-99`, `:272-282` | Folder capture of a UNC path: `core/typose-core/src/local.rs:846`. A file capture's refusals: none. |
| W10 | The held source handle is proved local. Its volume must be `FILE_DEVICE_DISK`, without `FILE_REMOTE_DEVICE`, `FILE_REMOTE_DEVICE_VSMB` or WebDAV. The handle must also pass W14. | A capability on a share, or a cloud-backed source | `core/typose-core/src/local.rs:103`, `:414-444` | none: no test makes a remote volume |
| W11 | The drive root `X:\` is opened by path, once. The comment says this "is permitted only here". It opens with traverse and read-attributes access, all share modes, `BACKUP_SEMANTICS`, `OPEN_REPARSE_POINT`, `OPEN_NO_RECALL` and identification-level QoS. Then W14 and W10 run on it. | Following a reparse at the root; a remote root | `core/typose-core/src/local.rs:104-106`, `:392-412` | `core/typose-core/src/local.rs:849-859` |
| W12 | The walk from the root must reach the held source. It must reach the same `FILE_ID_INFO` identity as the handle the manual open holds. | A path swapped between the manual open and the capture | `core/typose-core/src/local.rs:107-110` | `core/typose-core/src/local.rs:849-859` |

### 2.3 The walk

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W13 | One `NtCreateFile` per component, relative to the parent handle. Each call uses `FILE_OPEN_REPARSE_POINT` and identification QoS, and is case-insensitive. Inner components use `FILE_DIRECTORY_FILE`, the leaf `FILE_NON_DIRECTORY_FILE`. All share modes are used, so files stay deletable. Files also get `FILE_OPEN_NO_RECALL`. | Following a junction, symlink or mount point; locking files | `core/typose-core/src/local.rs:450-532` | `core/typose-core/src/local.rs:861-881`, `:883-910`, `:912-928`; `core/typose-core/src/doc.rs:1723-1746` |
| W14 | Each handle is checked after its open. `GetFileType` must be `FILE_TYPE_DISK`. Refused are `REPARSE_POINT`, `OFFLINE`, `RECALL_ON_OPEN` and `RECALL_ON_DATA_ACCESS`, and any reparse tag. An inner component must be a directory and the leaf a regular file. A pending status is refused. | Pipes and devices; reparse points; cloud placeholders that would download | `core/typose-core/src/local.rs:534-572` | Reparse tag and kind: `core/typose-core/src/local.rs:912-928`, `:930-944`. The cloud attributes and `GetFileType` alone: none. |
| W15 | Every later open walks again: the initial open, each identity check, Reload, the index handle and images. A derived document never regains path access, Reload included. | A display path that now leads elsewhere | `core/typose-core/src/local.rs:142-158`; `core/typose-core/src/doc.rs:222-224`, `:265-290`, `:500-548`, `:556-570` | `core/typose-core/src/doc.rs:1625-1662`, `:1767-1788`, `:1802-1829`; `e2e/links.e2e.ts:160`, `:201` |

### 2.4 Identity and the saved session

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W16 | Route identity is `FILE_ID_INFO`: a 64-bit volume serial and a 128-bit file id. It is compared at capture, at a folder open, at a folder entry (file id only), at binding, at every local read check and for images. | A replaced file passing as the original | `core/typose-core/src/local.rs:177-188`, `:574-588`; `core/typose-core/src/local/folder.rs:129`, `:269-271`, `:305`; `core/typose-core/src/doc.rs:532-547`; `core/typose-core/src/image_resource.rs:104-110` | `core/typose-core/src/local.rs:780-795`; `core/typose-core/src/image_resource.rs:578-598` |
| W17 | Manual identity is `GetFileInformationByHandle`: a 32-bit volume serial and a 64-bit index, plus size and modified time. It is taken from the same handle as the bytes. Each read check takes it again from the path. The same id with a larger size is growth; anything else freezes. | Atomic replace, truncation, a swap while opening | `core/typose-core/src/doc.rs:44-66`, `:190-203`, `:234-240`, `:572-615` | `core/typose-core/src/doc.rs:1593-1623`, `:1664-1692` |
| W18 | Within one run, a closed derived tab keeps only its route, under a ticket bound to the core session. A ticket from another session is Stale. | A route outliving its core | `app/core-host/dispatch.ts:1441-1497`; `core/typose-node/src/lib.rs:612-618` | `e2e/navigation-state.e2e.ts:35`; `e2e/tabs.e2e.ts:379` |
| W19 | Saved-session format and restore. Format: a root is `{path, identity}`, with identity `{volume:016x}-{file id: 32 hex}`. The host and the session validator accept only `^[0-9a-f]{16}-[0-9a-f]{32}$`; an invalid identity discards the whole saved session. A folder tab is the root's path and identity plus name segments, with no `.`, `..` or separators. Restore: a network root stays unopened. Any other root is captured again by path and compared; on a mismatch the root is removed with "Folder changed · select it again using Locate…". Folder tabs reopen by listing names under the matching root, never by path. Manual tabs reopen by path. Link-reached tabs return unopened: "The source must be selected again after restart". Quick open also skips a changed root. | Authority over a different folder at a remembered path | `core/typose-core/src/local/folder.rs:60-73`; `app/core-host/dispatch.ts:1186-1188`; `app/shared/session.ts:33-35`, `:44-49`, `:67-73`; `app/renderer/App.tsx:192-211`; `app/renderer/ReaderCard.tsx:1520-1538`, `:1550-1580`, `:1601-1624`; `app/renderer/workspace-search.ts:12-19` | `app/main/session-store.test.ts:47-62`; `e2e/session-restore.e2e.ts:122`, `:141`; `e2e/workspace-controls.e2e.ts:249`; `e2e/links.e2e.ts:160` |

### 2.5 Network paths

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W20 | Links and images never name a share. W1 and W3 apply. The sanitizer makes `//host`, `\\host` and every scheme but http, https and mailto inert. For images it also refuses mailto, and every `file:` form except `file:///X:/`. | A render or click reaching a host and sending credentials | `core/typose-core/src/sanitize.rs:217-249` | `core/typose-core/src/sanitize.rs:383-402`, `:416-430`; `core/typose-core/src/local.rs:612-615` |
| W21 | Capture proves the volume local (W10, W11). | A capability on a share | as W10 | as W10 |
| W22 | Launch and live tail. `store::network` returns true for UNC paths. It also returns true for a drive letter that maps to the network redirector, directly or through a `subst` chain. It uses string work and `QueryDosDeviceW` only, so nothing is opened. Restore leaves such roots and tabs unopened, and the live-tail poll skips them. On Unix it always returns false. | Touching a share at launch or once a second | `core/typose-core/src/store.rs:164-177`, `:238-320`; `app/renderer/App.tsx:195`; `app/renderer/ReaderCard.tsx:1588`; `app/renderer/follow.ts:44-46` | `core/typose-core/src/doc.rs:1453-1481`; `e2e/session-restore.e2e.ts:72`; `app/renderer/follow.test.ts:100` |
| W23 | Drops and hand-offs refuse network and device forms before anything touches them. | A drop or hand-off reaching a host | `app/main/launch.ts:42-55`; `app/main/handoff.ts:33-42` | `app/main/launch.test.ts:68`; `app/main/handoff.test.ts:62`, `:101` |

### 2.6 Devices, pipes and other non-files

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W24 | A manual open is refused before any open, in four steps. (1) The path form: `\\.\`, `\\?\` and `\??\`; pipe, mailslot and `IPC$` shares; reserved names in the last component. (2) The drive letter's DOS-device target, read with `QueryDosDeviceW`: pipe, mailslot and other device aliases are refused, and `subst` and redirector targets are translated. (3) Every link in the path, resolved from its own attributes and target, up to 32 links, never opening the target. (4) A query-only open, and "a folder" or "not a regular file". | Connecting to a pipe server; opening a device | `core/typose-core/src/store.rs:129-144`, `:182-236`, `:264-392` | `core/typose-core/src/doc.rs:1176-1217`, `:1329-1375`, `:1483-1509` |
| W25 | The open refuses a handle that isn't a disk file. On Windows: `GetFileType` must be disk, the file must be regular, and identification QoS is used. On Unix: `O_NONBLOCK`, then `fstat` must say regular. | A path swapped to a pipe or FIFO after W24 | `core/typose-core/src/store.rs:407-432` | `core/typose-core/src/doc.rs:1571-1585` (Unix FIFO); `e2e/open-paths.e2e.ts:149` (not on Windows) |
| W26 | Later checks of a manual document run W24's link walk again before their by-path stat. The index reopens the handle, never the path. | A path re-pointed at a pipe after the open | `core/typose-core/src/doc.rs:603-615`; `core/typose-core/src/store.rs:691-713` | `core/typose-core/src/doc.rs:1511-1569` |
| W27 | The by-path window. See the paragraph below. | — | `core/typose-core/src/store.rs:134-149`, `:407-423`; `core/typose-core/src/doc.rs:235-239`, `:607-614` | the race itself: none |

**W27, stated exactly.** The comment on `query_open` says a swap may win "the race between the route walk and this open" (`core/typose-core/src/store.rs:146-149`). There are two such windows:

- **Manual open.** In `Document::open_with`, `route_refusal` returns (`store.rs:134`, via `doc.rs:235`). Then the display path is opened by name twice: by `query_open` (`store.rs:140`) and by `open_regular` (`store.rs:409-423`, called at `doc.rs:239`).
- **Each later identity check of a manually opened document.** `route_refusal` runs at `doc.rs:609`. Then `FileId::of` opens the path at `doc.rs:614` (`doc.rs:47`).

In either window, a junction on the path can be re-pointed at `\??\pipe\`, or the drive letter redefined. `DefineDosDeviceW` needs no privilege (`doc.rs:1402-1403`). The open then connects to that pipe's server. Identification-level QoS lets the server identify the caller but not impersonate it (`store.rs:146-149`, `:160`, `:421-422`). `open_regular` then refuses the handle as not a disk file (`store.rs:425-431`).

Routes have no such window: links, folder entries, images and saved routes walk from a held handle. Capture's one by-path open is the drive root (W11), and W10 and W12 catch a remapped letter there.

### 2.7 Folder roots, images and hand-off

| # | Check | Stops | Where | Pinned by |
|---|---|---|---|---|
| W28 | Folder capture runs W9–W11, and opens the final directory with list access. At most 16 roots. On Unix it is refused: "folder browsing is currently available on Windows only". | As W9–W11 | `core/typose-core/src/local/folder.rs:34-44`, `:215-259`; `app/core-host/dispatch.ts:1173` | `core/typose-core/src/local.rs:743-796`, `:830-847` |
| W29 | Listing filters. Names that fail W2 or W4 are skipped. Hidden means a leading dot or the HIDDEN attribute. Reparse, offline, recall or tagged entries list as unsupported and are never walked. Bounds: 4,096 nodes per root and 64 pending scans. | Walking through a junction; unbounded tables | `core/typose-core/src/local/folder.rs:12-15`, `:366-435` | `core/typose-core/src/local.rs:743-796`, `:830-847` |
| W30 | An entry opens by walking from the folder handle. The listed 128-bit id must match, or "folder entry changed; refresh the folder". Only files from the supported list open. | A replaced entry opening under an old id | `core/typose-core/src/local/folder.rs:122-134`, `:204-212`, `:261-290` | `core/typose-core/src/local.rs:780-795` |
| W31 | Binding a manual document to a root. It happens only at open or Reload, longest root first. The walk from the root must reach the held source's identity. A root added later does not widen an open document until Reload. | A display path claiming a root it isn't in | `app/core-host/dispatch.ts:340-343`, `:1627-1632`; `core/typose-core/src/local/folder.rs:292-310`; `core/typose-core/src/doc.rs:411-419` | `core/typose-core/src/local.rs:798-828`; `core/typose-core/src/doc.rs:1694-1721` |
| W32 | Local images. The source must be Markdown with this generation's build. The host takes relative paths and `file:///X:/`, never a leading separator. The core resolves through the held capability with any extension. The file must be regular and at most 8 MiB. It is read once; then the source is checked, the route walked again, and identity, size and modified time compared on both handles. | Image reads outside the capability; reading a file that changed | `app/core-host/dispatch.ts:1530-1534`; `core/typose-core/src/image_resource.rs:58-113` | `core/typose-core/src/image_resource.rs:578-598`; `e2e/images.e2e.ts:12`, `:264` |
| W33 | Hand-off and external URLs. A hand-off needs a one-shot gesture token, at most a second old. The path must be one main granted, or one the core resolves for a held document, entry or link. It must be a plain local absolute path in normal form. Open with default app takes only allowlisted extensions, and never a program or a folder; main stats the path for the folder test. External URLs: only http, https and mailto, and only from the app's main frame. | Launching programs; acting on a page's choice | `app/main/handoff.ts:33-95`; `app/shared/handoff.ts:4-37`; `app/main/index.ts:421-430`; `app/main/external.ts:21-49` | `app/main/handoff.test.ts:27-142`; `app/main/external.test.ts:22-148`; `e2e/hand-off.e2e.ts:237`, `:296` |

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

**Rule.** The only containment is a walk from a held directory fd, one name per call. Typose never compares resolved path strings (`realpath`, `F_GETPATH`) to decide containment.

The walk goes like this:

- **The root.** `open(…, O_RDONLY | O_DIRECTORY | O_CLOEXEC)`, captured as in §3.3.
- **Each inner component.** `openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)`. Then `fstat`: it must be a directory on the root's `st_dev`.
- **The leaf, first.** `fstatat(parent, name, AT_SYMLINK_NOFOLLOW)` must say `S_ISREG`.
- **The leaf, then.** `openat(parent, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_NOCTTY | O_CLOEXEC)`. Then `fstat` must say `S_ISREG`, with the same `(st_dev, st_ino)` as the `fstatat`.

`.` and `..` never reach the kernel; W5 and W6 resolve them lexically. No name contains `/`. Each call therefore resolves exactly one name. The only link the kernel could follow is that name, and `O_NOFOLLOW` refuses it.

| Case | What happens | How known |
|---|---|---|
| `..` | Refused lexically above the root (W5, W6). It must never be passed: `openat(dirfd, "..")` opens the parent. | [run L3] |
| Symlink, final component | `O_NOFOLLOW` fails with `ELOOP`. | Linux [run L1] [doc D1]; macOS [doc D6] |
| Symlink, middle component | `O_DIRECTORY \| O_NOFOLLOW` fails. Linux returns `ENOTDIR`, not `ELOOP`. The walk names the reason with `fstatat(…, AT_SYMLINK_NOFOLLOW)`. | Linux [run L2]; macOS `ELOOP` for `O_NOFOLLOW` [doc D6]; macOS errno with `O_DIRECTORY` [not confirmed: run the walk test on a Mac] |
| Hard link | Accepted. A hard link is the file: same `(st_dev, st_ino)` as the original, which may lie outside the root by name. It cannot cross filesystems. Windows accepts NTFS hard links too: W14 refuses reparse points, not link counts. macOS `O_UNIQUE` would refuse files with several links, but is not used: it refuses ordinary files and has no Linux equivalent. | [run L11] [run L16]; `O_UNIQUE` [doc D6] |
| Bind mount (Linux) | Refused. Its `st_dev` equals its parent's, so the `st_dev` test misses it. `RESOLVE_NO_XDEV` refuses it, and `STATX_ATTR_MOUNT_ROOT` marks it. | [run L7] [run L9] [run L10] [doc D2] [doc D4] |
| Mount point crossed mid-walk | Refused, as W13 refuses a volume mount point (a reparse point). Linux: `openat2(… RESOLVE_NO_XDEV)` fails `EXDEV`; without `openat2`, an `st_dev` change or `STATX_ATTR_MOUNT_ROOT` after the open. macOS: an `st_dev` change after the open. | Linux [run L6] [run L9] [run L10]; macOS [not confirmed: run on a Mac with a disk image mounted inside the root] |

**Stricter options.**

- **Linux: `openat2` with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV | RESOLVE_NO_MAGICLINKS`.** It arrived in Linux 5.6 [doc D2]. In a per-name walk, BENEATH and NO_SYMLINKS add nothing. NO_XDEV adds the bind-mount refusal during resolution, before an fd to the other mount exists [run L7].
- **macOS: `O_NOFOLLOW_ANY`.** It first appears in xnu-7195 [doc D7]. For a single name it equals `O_NOFOLLOW`.
- **macOS: `O_RESOLVE_BENEATH`.** It first appears in xnu-11417 [doc D7]. Electron 45 supports macOS 13 and later [doc D19], so not every supported Mac has it. Single names cannot escape anyway.

**Decision.** The per-name walk is the rule on both systems.

- **Linux.** Each step uses `openat2` with all four flags. If `openat2` fails with `ENOSYS`, the step falls back to `openat` with the `st_dev` and `statx` checks. The fallback's limit: before Linux 5.8 there is no `STATX_ATTR_MOUNT_ROOT` [doc D4], so a same-filesystem bind mount is not seen. Whether a seccomp filter returns `ENOSYS` or `EPERM` for `openat2` is [not confirmed: run under the Flatpak and Snap sandboxes], so `EPERM` from the first `openat2` also selects the fallback.
- **macOS.** Each step adds `O_NOFOLLOW_ANY`, which costs nothing and survives a later change to multi-name opens. `O_RESOLVE_BENEATH` is not used.

**What the user sees.** "Not opened: symbolic links and mount points are not followed". This is new wording, replacing Windows' "reparse and cloud-backed paths are not supported" (`local.rs:565`). Escape keeps "local path escapes the selected folder" (`local.rs:207`).

**Hosted-runner test.** These are `#[cfg(unix)]` Rust tests on the Ubuntu and macOS runners. They build a root with a final and a middle symlink, a hard link and a FIFO. They trace the names the walk opens, as `OPENS` does (`local.rs:390`), and assert that nothing past a link is touched. The mount cases need privilege: `sudo mount --bind` on Ubuntu, and `hdiutil attach` of a disk image on macOS [not confirmed: hosted runners' passwordless sudo and `hdiutil` use, checked by one dispatched run].

### 3.2 The lexical layer

**Separators.** `/` and `\` are both separators in links (design brief `:290`). A POSIX name may contain `\` [run L20], but a link cannot name such a file.

**Characters and reserved names.** W1–W4 stay on every OS. The host check already runs everywhere: `app/core-host/local-target.ts` has no platform test. So POSIX-legal names cannot be reached by a link if they contain `< > " | ? * :`, end in `.` or a space, or carry a Windows device stem [run L20]. The sidebar skips them too (W29). They still open manually. POSIX itself reserves only `/` and NUL.

**Non-UTF-8 names.** Paths are Rust `str` (`local.rs:90`, "local path is not Unicode"). A POSIX name that isn't UTF-8 is refused by links and skipped by listings.

**Case.** Windows opens case-insensitively (`OBJ_CASE_INSENSITIVE`, `local.rs:490`). APFS on macOS is case-insensitive by default and preserves case [doc D14]. Linux file systems are case-sensitive [run L19]. The brief promises a case-insensitive fallback with a "Case differs" hint (design brief `:292`). The rule:

- Try the exact name first.
- On `ENOENT` at any step, list the parent fd (`fdopendir` on a `dup`).
- Accept exactly one name equal under Unicode case folding and NFC. Open it with the same flags, and mark the link "Case differs: ‹name›".
- With no match, or several: "Not found: ‹path›".

The fallback applies only below a root. Root membership (§3.9) compares bytes exactly on POSIX. Otherwise, on Linux a root `/home/z/Proj` would claim `/home/z/proj/x`, a different folder. macOS can tell a case-sensitive volume by `_PC_CASE_SENSITIVE` [doc D13], but the exact rule is simpler and refuses only.

**Normalisation.** APFS preserves both case and normalisation, and is normalisation-insensitive since High Sierra. HFS+ stores the normalised form [doc D14]. Linux compares bytes [run L19]. Typose never normalises the bytes it sends; the fallback above covers NFC against NFD.

**Lengths.** The 32 KiB target bound and the 32,767-unit path bound (W2) stay on every OS. A POSIX component is limited to 255 bytes, not 255 UTF-16 units. That is NAME_MAX on Linux [run L20] and on macOS [doc D13], and the kernel's `ENAMETOOLONG` would refuse it anyway [run L20]. PATH_MAX (4096 on Linux [run L20], 1024 on macOS [doc D13]) does not bound a per-name walk. It does bound a path read back from a handle (§3.3).

**Hosted-runner test.** Unit tests of the normaliser with POSIX inputs, on every OS. The case-fallback test needs a case-sensitive volume (Linux runner) and a case-insensitive one (macOS runner) [not confirmed: the macOS runner's volume variant, read with `diskutil info /`].

### 3.3 What replaces the drive capability for manual opens

**Windows today.** Opening a Markdown file manually captures its drive root (W8–W12). Its relative links, and its `file:///X:/` links, may then reach any file on that drive (W5).

**POSIX rule.** Pending OP1, the proposal is the source's mount.

- **The capability root.** It is the root of the mount that holds the source: the deepest directory on the source's path where a mount begins. A mount begins where `st_dev` changes, or, on Linux 5.8+, at a directory that `STATX_ATTR_MOUNT_ROOT` marks. This is the nearest equivalent of "the drive".
- **Relative links.** They may climb with `..` up to that directory, never past it.
- **Absolute paths.** They follow §3.9, not this capability.

**Mechanism.** Capture runs only in the explicit manual-open phase, as W8 does.

1. Read the held source handle's own path: `fcntl(fd, F_GETPATH)` on macOS [doc D5], or `readlink("/proc/self/fd/N")` on Linux [run L21]. A Linux result ending in " (deleted)" is refused [run L21]. The display path is not used.
2. Walk that path from `open("/", O_DIRECTORY)` with §3.1's steps. Here, unlike later walks, mount crossings are allowed, and each crossed filesystem is checked as in §3.5.
3. The walk must reach the held handle's `(st_dev, st_ino)` (W12).
4. Keep the fd of the deepest directory where a mount begins as the root.

On macOS, `F_GETPATH` may return a firmlinked path such as `/Users/…`, and `F_GETPATH_NOFIRMLINK` exists [doc D5]. Whether `O_NOFOLLOW` walks through a firmlink, and whether `st_dev` changes across one, is [not confirmed: run the capture walk on a Mac for a file under `/Users`].

A folder root is captured the same way. Its path is opened once by name, the one by-path open, as W11's `X:\` is. Then `F_GETPATH` or `/proc/self/fd` is read on that fd, and the walk from `/` runs as above. Because the path comes from the handle, a symlink above the root is followed once, at capture. Windows refuses a junction above a root instead (W13 during capture). OP3 decides between the two.

**What the user sees.** A failed capture keeps today's behaviour: the document opens, and its links say "local files are unavailable for this source; select it manually again" (`doc.rs:471-473`).

**Hosted-runner test.** On both runners: capture a source two levels below a fresh directory. Assert that `../x` opens. Assert that a symlinked ancestor follows OP3's choice.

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

**Saved-session format.** The validator accepts only `^[0-9a-f]{16}-[0-9a-f]{32}$`, and an invalid identity discards the whole saved session (`app/shared/session.ts:33`, `:47`). So the POSIX identity keeps that shape: `{A:016x}-{st_ino:016x}{birth:016x}`, with birth in nanoseconds since the epoch, or zero when absent. `A` is the open choice (OP4): `st_dev`, or zero. A session never moves between machines in normal use; if one did, the identity would not match, and the root would ask for Locate…, the safe outcome.

**What restore checks on POSIX.** The same flow as W19, in four steps:

1. The network test of §3.5 (2), which touches nothing remote.
2. Capture again by path, as in §3.3.
3. Compare identity. A mismatch gives "Folder changed · select it again using Locate…".
4. Reopen folder tabs by names under the root.

Manual tabs reopen by path after the network test. Link-reached tabs come back unopened.

**Hosted-runner test.** On both runners: add a root, save the session, then replace the folder at its path. Restore must say "Folder changed". A renamed-away root must say "Folder not found".

### 3.5 Network and FUSE mounts

There are two jobs. Capture must never give a capability on a network or FUSE file system (W10, W21). Launch and the live-tail poll must never touch a network path without a click (W22).

**(1) Capture.** `fstatfs` runs on every directory fd of the capture walk and on the source handle.

- **Linux: refused by `f_type`** [doc D3]. Every type here came from the man page except Ceph.
  - NFS `0x6969`; SMB `0x517b`; CIFS `0xff534d42`; SMB2 `0xfe534d42`.
  - 9P `0x01021997`; AFS `0x5346414f`; Coda `0x73757245`; NCP `0x564c`; OCFS2 `0x7461636f`.
  - FUSE `0x65735546`; autofs `0x0187`.
  - Pseudo file systems, whose files look regular: proc `0x9fa0`, sysfs `0x62656572`, debugfs `0x64626720`, devpts `0x1cd1`.
  - Ceph: [not confirmed: its constant is not on the man page; read `linux/magic.h`].
- **macOS: refused** unless `f_flags` has `MNT_LOCAL` [doc D12]. Also refused by `f_fstypename`: `autofs`, `devfs`, and the FUSE names `macfuse` and `osxfuse` [not confirmed: the exact type names, read with `mount` on a Mac with each installed].

A refused capture says "local links are off · ‹folder› is on a network or FUSE file system". The Windows wording is "the source drive is not a proved local disk" (`local.rs:441`).

After capture, no walk can leave the root's mount (§3.1). A root on a local file system therefore never reaches a network one, and no later step needs this test. This matches W10's comment that only the explicit manual-open phase proves locality (`local.rs:420`).

**(2) Launch and live tail.** This replaces `store::network`, which returns false on Unix today. The rule touches nothing on a share:

1. Read the mount table: `/proc/self/mountinfo` on Linux [run L17], `getfsstat(…, MNT_NOWAIT)` on macOS. `MNT_NOWAIT` returns what the kernel holds without asking any file system [doc D12]. Whether reading `mountinfo` can block on a dead NFS server is [not confirmed: read it with a hard NFS mount whose server is down].
2. Walk the path lexically from `/`. At each prefix, a network, FUSE or autofs mount means network.
3. Otherwise `lstat` the next component, which lives on a local mount. If it is a symlink, `readlink` it and splice the target in, at most 32 times, as `store.rs:202` allows.

This follows symlinks; Windows' `network()` does not (OP8). The words stay those of W22: "Not opened at launch", with Retry.

**The POSIX UNC.** On macOS, Apple's automounter map mounts `/home` and `/Network/Servers` by autofs. The `/net -hosts` line, under which a lookup of a host name would mount that host, is commented out [doc D17]. On Linux the same map is a distribution choice. Refusing autofs keeps a name like `/net/host` from ever contacting a host, at capture and in (2).

**Hosted-runner test.** On Linux, a probe against `/proc` shows the `f_type` checks work [run L17]. A runner has no NFS or SMB server, so a unit test feeds (2) a fixed mount table and asserts its answers. Capture on `/proc` must be refused.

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

- **Walk leaf.** `fstatat(AT_SYMLINK_NOFOLLOW)` must say `S_ISREG` before any open. It sees a FIFO without opening it [run L12]. Then the open of §3.1 runs, and `fstat` is compared with the `fstatat`.
- **`O_NONBLOCK`.** A FIFO swapped in afterwards opens at once [run L13], where a plain open blocks [run L14]. The `fstat` then refuses it.
- **Sockets.** An open of a socket fails with `ENXIO` [run L15] [doc D1].
- **`O_NOCTTY`.** A terminal swapped in cannot become the controlling terminal [doc D1].

**Devices in the window.** Planting a device node needs `mknod`, which an ordinary user cannot do [run L16]. The other route is a hard link from `/dev`, and that fails with `EXDEV` across file systems [run L16]. A race in a user-writable tree therefore needs privilege. Linux `O_PATH` (open, check, then reopen) would close even that window [doc D1]. It is not proposed: xnu's `fcntl.h` defines no `O_PATH` [doc D5].

**Manual opens.** They use the same flags but follow symlinks, because a manual open is the user's choice, as on Windows. Today `store.rs:141-142` stats the path and `store.rs:409-416` opens it with `O_NONBLOCK`; `O_NOCTTY` is not among the flags `store.rs:413` passes. The rule adds it.

**What the user sees.** Today's words stay for every non-regular type: "a folder" or "not a regular file" (`store.rs:143`). The card reads "Can't open ‹path› · refused: not a regular file" (`e2e/open-paths.e2e.ts:157`).

**Hosted-runner test.** `core/typose-core/src/doc.rs:1571-1585` already pins the manual FIFO case. New walk tests cover a FIFO, a bound `AF_UNIX` socket and `/dev/null` reached by an absolute link. All are refused and nothing blocks. Both runners allow `mkfifo` and socket binds as a normal user [run L12–L15 on Linux; not confirmed on the macOS runner].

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

**Prompts nobody clicked for.** Images load without a click. A Markdown file in `~/Desktop` with an image under `~/Documents` would raise a Documents prompt at render. OP7 decides.

**Hosted-runner test.** Only the errno-to-message mapping, as a unit test. Granting or denying consent on a hosted runner is [not confirmed: likely impossible without a configuration profile]. The rest is a manual check on a Mac.

### 3.9 An absolute path opens only inside an open root

**Windows today.** The brief's rule does not hold in full:

- **A leading `/`** is root-relative, and only from a source in a folder (`dispatch.ts:1422-1423`, W6).
- **An absolute file path** in a link or image must be `file:///X:/…` (`local-target.ts:27-31`).
  - From a source in a folder, it must lie inside that source's own folder (`local.rs:217-221`).
  - From a manual source in no root, it may name any file on the source's drive (`local.rs:306-313`; the test at `local.rs:603` opens `c:/else/next.md`).
- **`~`** is an ordinary name; W4 does not refuse it. `~/x.md` resolves to `‹source folder›\~\x.md`.
- **A root opened later** does not reach an open document until Reload (W31).

**Proposed rule.** It covers links, images and tool-call paths alike; OP2 decides whether Windows changes to match.

An absolute path is a POSIX `file:///…` URL in a link or an image, or an absolute tool-call path. After lexical normalisation (§3.2), it must lie byte for byte below the path of an open root. If several roots match, the longest wins. The walk from that root's held fd must then reach a regular file (§3.1). The document it opens is scoped to that root, as W31 scopes a bound document.

| Case | Result |
|---|---|
| Inside an open root | Opens through that root. |
| Inside no root | Refused: "Not inside an open folder · add its folder to open it". This wording is new. |
| A root opened later | The roots open at the moment of the click decide. A root added later works from then on, with no Reload. W31's binding at open time is unchanged for a document's own scope. |
| `~`, `~user` | Never expanded. Neither is absolute: in a Markdown link, `~` is a relative name, resolved against the source's folder; a tool-call path starting with `~` is refused. |
| Inside by string, outside by walk | The string only picks the candidate root; folder.rs says the same: "A pathname is only a membership candidate" (`folder.rs:136`). The walk refuses a symlink or mount on the way (§3.1). A hard link is accepted (§3.1). |

Relative links are unchanged: they use the source's capability (§3.3, OP1). macOS and Linux differ here only as §3.2 says, in the case fallback below the root.

**Hosted-runner test.** Unit tests on both runners: an absolute path inside a root, inside none, under a root added after the source opened, starting with `~`, and through a symlink inside the root. Each asserts its outcome from the table above.

## 4. What tool-call path links need from this

These are the rules that bind tool-call path links on Windows today, so the feature can be built before the POSIX implementation exists.

1. **A transcript has no capability.** Capture runs only for Markdown (`doc.rs:249`), and link resolution requires a Markdown source (`doc.rs:463-465`, `lib.rs:937-939`). Tool-call links therefore need a resolve path that does not use the source's capability. It must go through open roots, as `Folder::bind` does for manual files (`folder.rs:292-310`):
   - the same drive;
   - W5's normalisation;
   - W6's ASCII case-insensitive prefix;
   - then W13–W14 from the root's handle.
2. **Absolute paths open only inside an open root (§3.9).** A relative tool-call path needs an absolute base, and the result must pass the same test. Trusting a working directory recorded in the file widens nothing only because the joined path is tested again.
3. **W1–W4 apply to the path.** UNC and device forms are inert (W3, W20). A path in the other system's form is inert: `/…` on Windows, `C:\…` on POSIX.
4. **Formats.** Links open md, markdown, txt, csv and tsv (`doc.rs:475-484`). Folder entries open a wider list (`folder.rs:204-212`). The feature must pick one of the two. Programs and scripts get only the executable sheet (`dispatch.ts:1602`).
5. **A tool-call link's document is local-only and scoped to its root (W15, W31).** It never falls back to its path, and after a restart it asks for reselection (W19).
6. **No network check of its own.** The root's capture already proved the volume local (W10, W28).
7. **Nothing at render.** A tool-call path opens or probes nothing until it is clicked. An unresolvable link is marked after a failed click, as links are today (design brief `:939`, `:989`).
8. **Roots are matched at the click** (§3.9), so a root added later works without reopening the transcript.

## 5. Open points for the maintainer

- [ ] **OP1. What replaces the drive capability for manual opens on POSIX (§3.3).**
  - (a) *The source's mount.* Parity with Windows' drive. It costs a mount-root search, and on macOS a firmlink question (§3.3).
  - (b) *The source's own folder and below.* Simplest. `../x` links from a manually opened file break unless its folder's parent is a root.
  - (c) *No capability outside a root.* Strictest. Every link from a manual file breaks until its folder is added.
  - **Recommendation:** (a). It keeps links working as they do on Windows, and the walk rules already refuse every escape route.
- [ ] **OP2. Absolute paths: which roots count, and does Windows change (§3.9).**
  - (a) *Any open root, for every source, on every OS.* Windows narrows: a manual source loses `file:///C:/…` anywhere on its drive, and a folder source gains other roots. It costs one Windows PR to a security rule.
  - (b) *Any open root on POSIX only.* Windows keeps today's rule, and the two systems differ.
  - (c) *The source's own root or mount, as Windows does today.* Tool-call paths from a transcript outside a root never open.
  - **Recommendation:** (a). One rule for every OS and for tool-call links, and the drive-wide `file:` reach goes away.
- [ ] **OP3. A symlink above the capture point (§3.3).**
  - (a) *Follow it once at capture*, through the handle's own path. macOS `/tmp` and `/var`, and a symlinked `/home`, then work as roots and sources. POSIX then differs from Windows.
  - (b) *Refuse, as Windows does for a junction.* Roots and Markdown links under such paths never work.
  - **Recommendation:** (a). The follow happens only in the explicit phase, and every later walk refuses links.
- [ ] **OP4. The POSIX root identity (§3.4).** Both options keep the existing 16-32 hex shape, so the validator does not change.
  - (a) *`st_dev`, then `st_ino` and birth time.* The closest analog. If device numbers change across reboots, it causes a spurious "Folder changed · Locate…" [not confirmed: how often they change on macOS, or on Linux btrfs subvolumes].
  - (b) *Zero, then `st_ino` and birth time.* Never spurious after a reboot. It mistakes a new folder at the same path for the old one only if its inode number and birth time both match, or, where birth time is absent, its inode number alone.
  - **Recommendation:** (b). A false "changed" costs a Locate on every affected reboot, while a false "same" needs a new folder at the exact path the user chose.
- [ ] **OP5. FUSE mounts (§3.5).**
  - (a) *Network-like.* No capability, and not opened at launch. Local FUSE file systems (encryption overlays and the like) lose roots and links.
  - (b) *Local.* A FUSE server may hang reads, see every access, or reach the network (sshfs), and Typose cannot tell which.
  - **Recommendation:** (a).
- [ ] **OP6. A dataless file on a manual open (§3.6).**
  - (a) *Refuse, and say so.* The user downloads it in Finder. POSIX is then stricter than a Windows manual open.
  - (b) *A Download button.* It runs one read on one thread with the policy ON at thread scope [doc D9]. It costs a separate read path and a progress state.
  - **Recommendation:** (a) now, (b) only if users ask.
- [ ] **OP7. Privacy prompts raised by images (§3.8).**
  - (a) *Allow.* An image under another protected folder raises a system prompt at render, which nobody clicked for.
  - (b) *Refuse an image* whose path lies under a protected folder (Desktop, Documents, Downloads, iCloud Drive) other than the source's own, with "Image not loaded · in a protected folder". It costs a lexical check against the home folder's protected paths.
  - **Recommendation:** (b). A document should not be able to make macOS ask the user for access.
- [ ] **OP8. Windows: `store::network` does not follow links (§2.5, W22).** It judges UNC and drive mappings only (`store.rs:238-254`). Restore of a manual tab whose path passes through a symlink to a share would reach the share at launch: W24's link walk calls `GetFileAttributesW` on the share. This comes from reading the code; it is untested.
  - (a) *Resolve links in `network()`* as W24's `first_link` does, without opening targets. It costs one small Windows PR to a security path.
  - (b) *Leave it.* Creating such a symlink needs Developer Mode or elevation [not confirmed on current Windows].
  - **Recommendation:** (a). It brings Windows in line with the POSIX rule in §3.5.

## 6. Not covered

- **Hand-off on POSIX, beyond `pathRefusal`.** The executable bit (the design brief proposes striking it, `:987`), `.app` bundles as folders, and `xdg-open` behaviour.
- **Sandboxed packaging.** Mac App Store, Flatpak, Snap, security-scoped bookmarks and portals.
- **Linux security modules.** SELinux and AppArmor denials, which return `EACCES` and read as "permission denied".
- **Windows edge cases.** ReFS and Dev Drive specifics, and `\\wsl$` paths (UNC, so refused).
- **Performance** of per-name walks and of the case fallback's directory scan.
- **Runs not made.** Nothing ran on macOS. Nothing ran on a real NFS, SMB, FUSE, autofs or btrfs mount, or on a kernel older than 6.6.
- **The quick-open walk on POSIX.** It is built on folder listings, so §3 covers it.

## Appendix A. Linux run

**Setup.** Docker Desktop 29.5.2 on a Windows 11 host; kernel `6.6.114.1-microsoft-standard-WSL2`, x86_64. Image `python:3.13-slim`, digest `sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7`. Options: `--network none`, plus `--cap-add SYS_ADMIN` for the two test mounts. The probe is a Python `ctypes` script calling `openat`, `openat2` (syscall 437), `fstatat`, `statx` and `fstatfs`. It ran as root, and as uid 1000 for L16's second half and for L22. Run 2026-11-30.

**Tree.** `root/` holds the following entries; `outside/secret.md` sits beside `root/`.

- regular files;
- a symlink to a file outside, and a symlink to a directory outside;
- a hard link to `outside/secret.md`;
- a FIFO and a bound socket;
- a tmpfs mount point, and a bind mount of `outside/` (same file system).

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
| L11 | hard link inside → file outside | opens; same `(st_dev, st_ino)`; `st_nlink` 2 |
| L12 | `fstatat(fifo, AT_SYMLINK_NOFOLLOW)` | `S_ISFIFO`, nothing opened |
| L13 | `openat(fifo, O_NONBLOCK\|O_NOFOLLOW\|O_NOCTTY)` | returns at once; `fstat` says FIFO |
| L14 | `openat(fifo)` without `O_NONBLOCK` | still blocked after 2 s |
| L15 | `openat` of a bound `AF_UNIX` socket | `ENXIO` |
| L16 | `link("/dev/null", …)` into the tree, as root and as uid 1000; `mknod` of a char device as uid 1000 | `EXDEV`; `EPERM` |
| L17 | `fstatfs` `f_type`: `/`, tmpfs, `/proc`, `/sys`, the host share | `0x794c7630` (overlay), `0x1021994`, `0x9fa0`, `0x62656572`, `0x1021997` (9p); `mountinfo` lists each mount with its type |
| L18 | identity: rename; replace by rename; unlink then create, 20 times | same `st_ino`; new `st_ino`; reused 20/20 on overlayfs, 0/20 on tmpfs |
| L19 | `openat("readme.md")` beside `README.md`; NFC name beside a stored NFD name | `ENOENT`; `ENOENT` |
| L20 | `pathconf` NAME_MAX, PATH_MAX; create a 256-byte and a 255-byte name; create `a\b:c<d>e\|f?g*h` | 255, 4096; `ENAMETOOLONG`, ok; ok |
| L21 | `readlink("/proc/self/fd/N")`, before and after `unlink` | the path; the path + " (deleted)" |
| L22 | uid 1000 opens a mode-000 file | `EACCES` |

## Appendix B. Sources

The xnu links are pinned to commit `f6217f891ac0bb64f3d375211650a4c1ff8ca1ea` of `apple-oss-distributions/xnu`.

- **D1.** Linux `open(2)`: `O_NOFOLLOW` (`ELOOP`), `O_NOCTTY`, `ENXIO` for a UNIX socket, `O_PATH`. https://man7.org/linux/man-pages/man2/open.2.html
- **D2.** Linux `openat2(2)`.
  - `RESOLVE_BENEATH`, `RESOLVE_NO_SYMLINKS`, `RESOLVE_NO_MAGICLINKS`.
  - `RESOLVE_NO_XDEV`: "including all bind mounts".
  - `EXDEV` and `ELOOP`.
  - First in Linux 5.6.

  https://man7.org/linux/man-pages/man2/openat2.2.html
- **D3.** Linux `statfs(2)`: the `f_type` constants (from `linux/magic.h`), and `f_fsid`'s unspecified contents. https://man7.org/linux/man-pages/man2/statfs.2.html
- **D4.** Linux `statx(2)`: `STATX_ATTR_MOUNT_ROOT` (5.8), `STATX_MNT_ID` (5.8), `STATX_BTIME` (may be absent from `stx_mask`). https://man7.org/linux/man-pages/man2/statx.2.html
- **D5.** xnu `bsd/sys/fcntl.h`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/fcntl.h
  - `O_RESOLVE_BENEATH`, L130.
  - `O_NOFOLLOW_ANY`, L182.
  - `F_GETPATH`, L303.
  - `F_GETPATH_NOFIRMLINK`, L370.
- **D6.** xnu `bsd/man/man2/open.2`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/open.2
  - `O_UNIQUE`, L161.
  - `O_NOFOLLOW_ANY`, L252-257.
  - `O_RESOLVE_BENEATH` and `ENOTCAPABLE`, L260-265.
  - `EDEADLK` for a dataless directory, L436-440.
- **D7.** xnu release tags, `bsd/sys/fcntl.h` at each tag. https://github.com/apple-oss-distributions/xnu/tags
  - `O_NOFOLLOW_ANY` is absent at `xnu-6153.141.1` and present at `xnu-7195.50.7.100.1`.
  - `O_RESOLVE_BENEATH` is absent at `xnu-11215.81.4` and present at `xnu-11417.101.15`.
  - The macOS release each tag shipped in is [not confirmed: read Apple's open-source release index].
- **D8.** xnu `bsd/sys/resource.h`. Present at `xnu-6153.141.1`, absent at `xnu-4903.270.47`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/resource.h
  - `IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES`, L570.
  - `IOPOL_SCOPE_PROCESS`, L581.
  - `IOPOL_MATERIALIZE_DATALESS_FILES_OFF`, L601.
  - `setiopolicy_np`, L645.
- **D9.** xnu `bsd/man/man3/getiopolicy_np.3`, L128-151. A process at DEFAULT follows the system default, OFF. New processes inherit their parent's policy. Thread scope follows process scope at DEFAULT. Errors are `EINVAL`. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man3/getiopolicy_np.3
- **D10.** xnu `bsd/man/man2/read.2`, L243-256: `ETIMEDOUT`, and `EDEADLK` for a dataless file the policy won't materialise. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/read.2
- **D11.** xnu `bsd/sys/stat.h`, in the 64-bit-inode `stat` macros: `st_birthtimespec`, L140; `st_flags`, L178. Also `SF_DATALESS`, L520. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/stat.h
- **D12.** xnu mount headers and man page.
  - `bsd/sys/mount.h`: `f_flags` and `f_fstypename`, L121-123; `MNT_LOCAL`, L324; `MNT_AUTOMOUNTED`, L332; `MNT_NOWAIT`, L399. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/mount.h
  - `bsd/man/man2/getfsstat.2`, L84-89: `MNT_NOWAIT` returns what the kernel holds. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/getfsstat.2
- **D13.** xnu limits and `pathconf` names.
  - `bsd/sys/syslimits.h`: `NAME_MAX` 255 bytes, L103; `PATH_MAX` 1024, L111. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/syslimits.h
  - `bsd/sys/unistd.h`: `_PC_CASE_SENSITIVE`, L154. https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/unistd.h
- **D14.** Apple File System Guide, FAQ (archived). Case-insensitive is the default on macOS. APFS preserves case and normalisation, and is normalisation-insensitive since High Sierra. HFS+ stores the normalised form. https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/APFS_Guide/FAQ/FAQ.html
- **D15.** Apple Platform Security, "Controlling app access to files". Documents, Downloads, Desktop, iCloud Drive and network volumes need consent; so do removable volumes. https://support.apple.com/guide/security/controlling-app-access-to-files-secddd1d86a6/web
- **D16.** Apple Developer Forums, "On File System Permissions", by Apple Developer Technical Support. BSD permissions and ACLs fail with `EACCES`; other mechanisms, privacy protections among them, fail with `EPERM`. https://developer.apple.com/forums/thread/678819
- **D17.** Apple `autofs`, `files/auto_master`. `/net -hosts` is commented out; `/home` is `auto_home`; `/Network/Servers` is `-fstab`. https://github.com/apple-oss-distributions/autofs/blob/0e7cc99bb7bf0550e3030881958d8e3ccd75d7b4/files/auto_master
- **D18.** Rust 1.96.0 (this repository's toolchain), `library/std/src/sys/io/error/unix.rs`, L142: `EACCES` and `EPERM` both map to `PermissionDenied`. https://github.com/rust-lang/rust/blob/1.96.0/library/std/src/sys/io/error/unix.rs
- **D19.** Electron v45.3.2 (this repository's Electron), `README.md`, L39: "macOS (Ventura and up)". https://github.com/electron/electron/blob/v45.3.2/README.md
