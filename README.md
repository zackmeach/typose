# Typose

Typose is a fast, local viewer for files and workspaces relevant for the agentic era.

It's a read-only desktop viewer for Markdown, text, CSV, TSV, JSON, JSONL, and YAML files on your machine. Open a file directly, browse a folder, or keep related files side by side. Switch to Raw when you need to see the source.

| File type | What you can do |
| --- | --- |
| Markdown | Read rendered Markdown, up to 8 MB a file, with tables, math, Mermaid diagrams, and supported local images. Images on the web aren't loaded: Typose makes no network requests. |
| CSV and TSV | Browse a grid, choose the delimiter and header behavior, and copy cells or ranges. |
| JSON and YAML | Expand a tree to inspect keys, values, and nested structures. |
| JSONL | Browse records by row. Recognized Claude Code sessions, OpenAI chat records and Codex sessions also have a Transcript view. |
| Plain text | Read, search, and jump to a line in Raw. |

Typose reads files on your machine and leaves the originals untouched. Its Rust core reads large files in pages and indexes them in the background. Raw is the fallback when a richer view reaches a format or memory limit.

## Install on Windows

Download `Typose-0.2.0-setup.exe` from the [latest release](https://github.com/zackmeach/typose/releases) and run it. It installs for your Windows account only, with no administrator prompt.

The installer adds Typose to **Open with** for Markdown, text, log, CSV, TSV, JSON, JSONL, and YAML files. It never sets Typose as their default app. A file type you've chosen an app for keeps it; for a type you haven't, Windows may open Typose or ask which app to use. To remove Typose, uninstall it in **Settings → Apps → Installed apps**.

To run Typose without installing it, download `Typose-0.2.0-win-x64.zip`, unzip it, and run `Typose.exe`. Keep the files beside it together.

### Typose isn't code-signed yet

Windows can't confirm who published an unsigned app:

- **SmartScreen** shows "Windows protected your PC" when you run the installer, and names the publisher as **Unknown publisher**. Select **More info**, then **Run anyway**.
- **Smart App Control**, on a PC where it's turned on, may block Typose. It has no way to allow a single app, so Typose can't run on that PC until its releases are signed.

0.2.0 isn't signed either. Releases are to be signed once SignPath Foundation accepts the project. See the [code signing policy](docs/code-signing-policy.md).

## Systems

| System | Release | What works |
| --- | --- | --- |
| Windows x64 | 0.2.0: installer and zip | Everything in this README |
| macOS and Linux | Not released yet | Built from source: single files only. Folders, links between local files, and local images in Markdown work on Windows only for now. |

## Known issues in 0.2.0

- On a PC with 8 GB of RAM, a large Markdown file opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full". How large depends on the file: in a test, a file of long paragraphs did so at 7 MB but not at 6 MB, and one of short paragraphs at 4 MB but not at 3 MB.
- On a PC with 8 GB of RAM, a Mermaid diagram in a large Markdown file can show its source, with "Diagram source kept · rendering budget exceeded" in its problem marker's tooltip: each diagram holds 512 MiB of Typose's memory budget while it draws. In a test, a file of short paragraphs kept its diagram's source at 2.5 MB but drew it at 2 MB; one of long paragraphs still drew its diagram at 4 MB.
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- When Typose's memory budget is nearly full, Close card can be refused while a diagram draws, with "Cannot open the view · Typose's memory budget is full". Close the card again once the diagram has drawn or been stopped.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Mermaid diagrams:
  - A diagram too large to draw takes up to 5 seconds to be stopped, and diagrams draw one at a time, so the diagrams after it wait. The window answers meanwhile.
  - A kanban diagram with a card whose id is its column's, or two columns each holding a card with the other's id, shows its source. Its problem marker's tooltip says "Diagram source kept · a group in it contains itself".
  - A diagram longer than 32,768 characters shows its source. Its tooltip says "Diagram source kept · rendering budget exceeded", not that the diagram is too long.
- Links:
  - `[[Wiki links]]` show as broken and don't open.
  - `![[...]]` embeds work only for an image file at that exact path; other embeds show a placeholder.
  - A link to a heading in another file (`other.md#section`) opens that file at its top, not at the heading.
  - Ctrl+clicking a link to a file that's already open opens it again in a second tab when the link writes its path differently from the tab, for example in another letter case. A tool-call path link always opens a new tab.
  - A link or image to a file that isn't inside a folder open in the sidebar doesn't open, unless it is a relative one that stays in the folder of a file opened by itself, or below it. Typose says "Not inside an open folder · add its folder to open it".
  - From a file in a folder open in the sidebar, a relative link or image that leads out of that folder doesn't open, even into another open folder; the message includes "local path escapes the selected folder". Write it as an absolute path (`file:///C:/…`) instead.
  - A link in a Transcript's messages doesn't open. For a link to a local file the message includes "local links require a Markdown source"; open that file from the folder or with Open file… instead.
- Quick open searches only the first 3,500 files and subfolders of each open folder (1,500 each when 16 folders are open), so files deep in a large folder may not appear. It also leaves out names Typose can't show, without saying so.
- You can open at most 16 folders, and the sidebar loads at most 4,096 entries of a top-level folder.
- A folder you add that is already in the sidebar is listed twice.
- HTML files open as source text, not as web pages.
- Each Ctrl+scroll step zooms by 10%, however small the movement, so a touchpad pinch jumps quickly between 50% and 200%.
- If Reopen closed tab, Back, or opening a file from a folder fails (for example because that file was deleted) just as a YAML file's Tree is being prepared, the YAML file's Tree tab can stay at "Preparing Tree…". Reload the YAML file (Ctrl+R), or select another file's tab, then the YAML file's tab again.
- If Reopen closed tab, Back, or opening a link or a file from a folder fails just as a Markdown file's images or diagrams, or a transcript's items, are loading, some images can say "Memory budget is full", a diagram or formula can stay as its source text, and transcript items can say the memory budget is exceeded, though memory isn't short. Select another file's tab, then this one again.
- A file another program is still writing is followed only while it grows at its end. Raw, and a JSONL file's Rows, Table and Transcript, follow it; Grid, Tree and Rendered keep what they built and say "File grew · Refresh". Following stops with "Changed on disk · Reload (Ctrl+R)" when the file is cut shorter, deleted, replaced by another file at its path (as when a log is rotated), rewritten at its old end, or given a new modified time at the same size; press Ctrl+R to read it again. When the memory budget can't hold the growth, the card keeps what it had and says "Can't follow · memory budget is full · Retry". On Windows, a file on a network share (a UNC path, a mapped network drive, or a link to either) isn't checked on the timer: it grows only when Typose next reads from it, for example as you scroll. A file that opened as "Empty file" stays so; press Ctrl+R once it has lines.
- In a JSONL file's Rows, an expanded last row closes when the file grows, and keyboard focus inside its details is lost.
- In a JSONL file's Table, a record opened with Inspect record closes when the file grows, if Table is on its last page or the new records add columns, and keyboard focus inside the record moves to its row.
- In Rows, a JSONL file that another program is still writing can keep showing a record as it was before it was finished, or show newly added lines as blank rows. Press Ctrl+R to read the file again.
- In Table, while Typose reads records another program has just added to a JSONL file, columns for their new keys can appear late, without the "discovering keys…" note Table shows when a file is first read.
- When Typose's memory budget is full while it follows a file that another program is writing, "Can't follow · memory budget is full · Retry" can go away by itself while the newest lines are still missing. They show once the file grows again, if the memory budget has room for them by then; if not, the notice comes back.
- A text file of 1 MiB or less that Typose opens while another program is part-way through writing an accented letter or emoji at its end can be read in the wrong encoding, so its non-English characters show garbled, and it may later stop with "Changed on disk". Press Ctrl+R to read it again.
- A message about printing, or about the window as a whole, such as "Cannot add folder · …", isn't tied to a tab: it shows on the tab in front until another message replaces it, and doesn't say which file it is about.
- In Raw, a file whose lines are very long runs of emoji can freeze the window when it first opens: 1.8 seconds on a Core i7-12700K for a test file of 40 lines, each about 30,000 UTF-16 units of emoji, and longer on a slower PC.
- In Raw with Wrap lines on, after the wrapped width changes on a long file (the reading width, the size of the card, or Wrap lines turned on), Ctrl+End can stop short of the end. Press Ctrl+End again.
- In Grid, pressing Row while a column sort that started from file order is still running does nothing. Press Row again once the sort has finished to put the rows back in file order.
- In Rendered Markdown, on a card only a little wider than the reading column plus the Outline, opening the Outline makes the text column narrower and the text rewraps.
- In Rendered Markdown, a right-click menu stays open after Alt or F10 moves the focus to the menu bar.
- Printing:
  - Printed Markdown leaves out images and task checkboxes. Mermaid diagrams do print.
  - A document printed with Microsoft Print to PDF has no selectable text and is large: 2,000 lines of plain text made a 34-page, 17.7 MB PDF.
  - A print job over 1,000 pages is refused.
  - A file that has grown since Grid, Tree or Rendered laid it out isn't printed from them until you press Refresh: printing fails with "Print failed · the file grew since this was laid out · Refresh, then print". From Raw, Rows, Table or Transcript, printing fails with "Print failed · the file grew since this was laid out · try again" if the file grew since Typose last checked it.
  - After a print, the status line can say "Print dialog closed" though the job goes on to print or save. It does with Microsoft Print to PDF, which asks where to save the file after the print dialog has closed.
  - Save image as… or Save as image…, chosen while a print is being prepared or sent, is refused with "Saving needs a click or key press on a Typose control" if the print is still going a minute later (its print dialog left open, say). Choose it again once the print is done.
  - If you switch to another lens or tab while Print is waiting behind a Save as image… or Copy as image that is still drawing a diagram, printing ends with "Print failed · The Markdown print range is no longer available". Print again.
- Uninstalling Typose while another program, such as a terminal, has Typose's install folder as its current folder takes about 10 seconds longer, with nothing on screen, and leaves the empty folder behind. Delete the folder once that program has let go of it.

[`CHANGELOG.md`](CHANGELOG.md) lists what each release changed.

## Build from source

Windows x64 is the primary development target. macOS and Linux have CI workflows, and some local file features are Windows-specific.

Install Git, Node.js 24, [Rustup](https://rustup.rs/), and Visual Studio Build Tools with **Desktop development with C++** and a Windows SDK. Rustup uses the version pinned in [`rust-toolchain.toml`](rust-toolchain.toml).

```powershell
git clone https://github.com/zackmeach/typose.git
cd typose
npm ci
npm run build:addon
npm run package
.\app\dist\win-unpacked\Typose.exe
```

The package is an unpacked app. Keep `Typose.exe` and the files alongside it together if you move it. `npm run package:win` also builds the installer and zip in `app\dist`.

On macOS (Apple silicon) and Linux, install Git, Node.js 24, and Rustup (and on macOS the Xcode Command Line Tools), run the same commands up to `npm run package`, then open `app/dist/mac-arm64/Typose.app` or run `app/dist/linux-unpacked/typose`. On Ubuntu 24.04 and later, AppArmor's limit on unprivileged user namespaces stops Electron's sandbox from starting; CI lifts it with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.

## Development

- [`app/`](app/) contains the Electron shell, React UI, and TypeScript core host.
- [`core/`](core/) contains the Rust reader, parsers, and Node addon.
- [`e2e/`](e2e/) contains the Playwright desktop tests.

After building the native addon, run the following from the repository root.

```powershell
npm run lint
npm run check
cargo test --locked --manifest-path core/Cargo.toml
```

Build the standalone package before running `npm run e2e:smoke`, which includes packaged-app tests.

## Code signing policy

See [`docs/code-signing-policy.md`](docs/code-signing-policy.md).

## License

Typose source code is available under either the [MIT License](LICENSE-MIT) or the [Apache License 2.0](LICENSE-APACHE), at your option. [Bundled fonts](app/renderer/assets/fonts/README.md), [bundled icons](app/renderer/assets/icons/README.md) and [vendored Rust crates](core/vendor/) carry their own notices and licenses.
