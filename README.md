# Typose

**A fast, read-only desktop viewer for the files agents read and write:** Markdown, JSONL sessions, CSV, JSON and YAML, each in a view built for it. Everything stays on your machine: Typose makes no network requests of its own.

**[Download Typose 0.2.0 for Windows](https://github.com/zackmeach/typose/releases/download/v0.2.0/Typose-0.2.0-setup.exe)** (x64, pre-release) · [How to install](#install-on-windows) · [All releases](https://github.com/zackmeach/typose/releases) · [Changelog](CHANGELOG.md)

![Typose showing a Markdown report with a diagram, beside the agent session that wrote it](docs/screenshot.png)

## Why Typose

- **Read an agent session as a conversation.** A Claude Code, Codex CLI or OpenAI chat `.jsonl` file opens as a Transcript: messages under their roles, thinking folded away, and each tool call with its output under it. A tool call's file path, such as a `Read` call's `file_path`, is a link.
- **Watch a file while it's written.** A log, or the session of an agent that's still running, grows on screen with no reload.
- **Keep a whole run in one window.** Open a folder, keep files in tabs or side by side, and follow the links between them: a click previews the target, Ctrl+click opens it in a tab, and Shift+click opens it alongside.
- **See each format as what it is.** Rendered Markdown with tables, math and Mermaid diagrams; a grid for CSV and TSV; a tree for JSON and YAML; rows and a table for JSONL. Raw is one click away in every file.
- **Open big files.** The Rust core reads a file in pages and indexes it in the background instead of loading it whole. The tests open a 1 GiB file and jump to its last line.
- **Private and read-only.** Typose never writes to a file it shows, and it makes no network requests of its own: no telemetry, no update checks, no web images. The one exception is a file you open from a network share, which is read from the share.

It's open source, under the MIT or Apache 2.0 license.

## What it opens

| File type | What you can do |
| --- | --- |
| Markdown | Read rendered Markdown, up to 8 MB a file, with tables, math, Mermaid diagrams, and supported local images. Images on the web aren't loaded. |
| CSV and TSV | Browse a grid, choose the delimiter and header behavior, and copy cells or ranges. |
| JSON and YAML | Expand a tree to inspect keys, values, and nested structures. |
| JSONL | Browse records by row. Recognized Claude Code sessions, OpenAI chat records and Codex sessions also have a Transcript view. |
| Plain text | Read, search, and jump to a line in Raw. |

Raw is the fallback when a richer view reaches a format or memory limit: Typose keeps to a memory budget and says so when a view won't fit.

## Install on Windows

1. Download [`Typose-0.2.0-setup.exe`](https://github.com/zackmeach/typose/releases/download/v0.2.0/Typose-0.2.0-setup.exe) and run it.
2. If Windows shows "Windows protected your PC", select **More info**, then **Run anyway**. It shows because Typose [isn't code-signed yet](#typose-isnt-code-signed-yet).
3. Open Typose from the Start menu or its desktop shortcut, and drop a file or a folder on the window. Or right-click a file in File Explorer and choose **Open with**, then **Typose**.

It installs for your Windows account only, with no administrator prompt.

The installer adds Typose to **Open with** for Markdown, text, log, CSV, TSV, JSON, JSONL, and YAML files. It never sets Typose as their default app. A file type you've chosen an app for keeps it; for a type you haven't, Windows may open Typose or ask which app to use. To remove Typose, uninstall it in **Settings → Apps → Installed apps**.

To run Typose without installing it, download [`Typose-0.2.0-win-x64.zip`](https://github.com/zackmeach/typose/releases/download/v0.2.0/Typose-0.2.0-win-x64.zip), unzip it, and run `Typose.exe`. Keep the files beside it together.

### Typose isn't code-signed yet

Windows can't confirm who published an unsigned app:

- **SmartScreen** shows "Windows protected your PC" when you run the installer, and names the publisher as **Unknown publisher**. Select **More info**, then **Run anyway**.
- **Smart App Control**, on a PC where it's turned on, may block Typose. It has no way to allow a single app, so Typose can't run on that PC until its releases are signed.

0.2.0 isn't signed either, and no release has a date for signing yet. See the [code signing policy](docs/code-signing-policy.md).

## Status

Typose is a pre-release.

| System | Release | What works |
| --- | --- | --- |
| Windows x64 | 0.2.0: installer and zip | Everything in this README |
| macOS and Linux | Not released yet | Built from source: single files only. Folders, links between local files, and local images in Markdown work on Windows only for now. |

The limits you're most likely to meet in 0.2.0:

- Typose shows files; it doesn't edit them.
- Most HTML tags inside Markdown, such as `<div>`, show as literal text, and an HTML file opens as its source.
- `[[Wiki links]]` aren't followed.
- WebP images, and images over 8 MiB, show a placeholder.
- A link or image opens only when its file is inside a folder open in the sidebar, or in or below the folder of a file you opened by itself.
- On a PC with 8 GB of RAM, a Markdown file of a few megabytes may open in Raw only.

The changelog has the [full list of known issues](CHANGELOG.md#known-issues) and what each release changed.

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
