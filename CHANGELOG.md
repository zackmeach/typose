# Changelog

## 0.1.2

Still a pre-release for Windows x64, and still not code-signed. Install `Typose-0.1.2-setup.exe`, over an earlier version if you have one, or unzip `Typose-0.1.2-win-x64.zip` into a new folder and run `Typose.exe`.

- **Files that grow are followed.** Typose checks the file shown in each card about once a second while its window is showing (on Windows, not a file on a network share). When another program has appended to it, the new lines show in Raw, and the new records in a JSONL file's Rows, Table and Transcript, with no Reload. If the view was at the end, it follows the new end; otherwise it stays where it is. Following leaves the keyboard focus where it was, except inside a JSONL record it closes (see Known issues). A tab that isn't shown catches up when you select it. A JSONL file with too few records to be recognised as a transcript when it was opened gets its Transcript tab once it has them, without switching to it.
- **"File grew · Refresh".** Over a file that grew, a CSV or TSV Grid, a JSON or YAML Tree and Rendered Markdown keep what they built and say "File grew · Refresh". Refresh builds that view again over the file as it is now. Find says "· File grew" once the file is longer than when the search ran, and Search again runs it over the longer file.
- **Codex sessions have a Transcript.** A Codex CLI session file (`.jsonl`) opens in Transcript, as a Claude Code session or an OpenAI chat file does: its messages under their roles, reasoning summaries behind "Thinking", and each tool call with its output nested under it. Its other records are behind "Show N session events".
- **A menu bar, and a Start page.** The title bar has File, Edit, View and Help menus in place of ☰ and its single list. A row with a shortcut shows it, and a row that acts on a file is off while no file is shown. F10 or Alt moves the focus to File. The app icon beside them, or View → Start page, opens a Start tab in the focused card, beside its files, with what an empty card shows: Open file…, Open folder… and Recent. A file opened from Start takes its place.
- **Settings is a panel over the window**, not a tab. Ctrl+, opens it, as do the File menu and the new Settings row at the bottom of the sidebar. Escape, its ✕ or a click outside closes it.
- **Reading width.** A Width slider at the bottom right of Rendered Markdown, and of Raw while Wrap lines is on, makes the reading column narrower or wider, from 40 to 200 characters (70 by default), for every card. It sets Rendered Markdown's column and caps Raw's wrapped text. Settings → Appearance lists it as Reading width.
- **File info.** Once a file is read, the card header no longer shows its line count and encoding. Every open file has a File info button instead: its popover gives the path, then the size, encoding and line count, then the format's own details. The header still shows work in progress, such as "Rendering…".
- **Open with… and folder menus.** Open with… replaces Open with default app: it brings up Windows' own Open with dialog for the file. It is in the card's ⋯ menu, the File menu, the palette, the sidebar's file menu, the binary-file card and the hand-off sheet. A folder in the sidebar has a menu too, by right-click, Shift+F10 or the Menu key: Copy path, Show in Explorer, and for a folder you added, Refresh and Remove from workspace. Show in Explorer is left out where it can only fail, such as for a whole drive.
- **A right-click menu in Rendered Markdown.** On an image: Copy image, Copy path (for an image from a local file) and Save image as…. On a Mermaid diagram: Copy as image, Copy source and Save as image…. On a formula: Copy TeX. Images and diagrams take the keyboard focus, and Shift+F10 or the Menu key opens the same menu. Saving writes a PNG where you choose, through Windows' save dialog.
- **Copying.** Copy path says nothing when it works; a failed copy still says why. A selection that ends inside a drawn formula copies the Markdown source with the whole formula. A code block's Copy code button is an icon in its top-right corner, shown on hover and on keyboard focus.
- **Printing.** Escape closes the print sheet while it prepares a print, as the sheet says: the sheet keeps the keyboard focus while it is busy.
- **Icons.** The chrome's icons are Codicons, drawn the same on every system. Markdown, CSV and TSV, JSON, JSONL, YAML and log files have their own marks, folders show a folder icon in the sidebar and in Recent, and a Mermaid diagram's problem marker is the same warning icon as a formula's.
- **Smaller changes.** A click on a Grid's Row heading, or Enter or Space on it, clears the sort and puts the rows back in file order. The sidebar has one toggle, in the title bar. A card's ✕ shows only when closing the card would do something.
- A Mermaid diagram with a group that contains itself, or a block diagram past 200 blocks or nested past 10 deep, shows its source and says why, in its problem marker's tooltip.
- On Windows, a path that reaches a network share through a link is a network path, as a UNC path is: it is not opened at restore, it is not checked on the timer that follows a growing file, and no part of it on the share is queried without a click.
- If something still holds `Typose.exe` open when you uninstall, such as a Typose process that is still exiting, the uninstaller tries again for up to 10 seconds to remove the install folder.
- Screen readers hear JSON and YAML Trees and a JSONL file's Rows as trees, a Transcript's turn titles as level-two headings, and the print sheet as a dialog.

### Known issues

- Typose isn't code-signed. SmartScreen shows "Unknown publisher": select **More info**, then **Run anyway**. On a PC with Smart App Control turned on, Windows may block Typose, with no way to allow it.
- On a PC with 8 GB of RAM, a Markdown file larger than about 7 MB opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full".
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Some Mermaid diagrams show their source, not a drawing:
  - A diagram of any kind with `%%{` written straight after a letter, digit or colon. Its problem marker's tooltip says "Diagram source kept · more than 200 blocks to lay out".
  - A diagram of any kind with "block" anywhere in its text, once its `space:` numbers add up to more than 200, those inside labels included. The tooltip gives the same reason.
  - A kanban diagram with a card whose id is its column's, or two columns each holding a card with the other's id. The tooltip says "Diagram source kept · a group in it contains itself".
- Some Mermaid diagrams, such as a large or densely linked one, can take many seconds to draw, and the window doesn't respond until it has finished. Typose can't stop a drawing once it has started.
- Links:
  - `[[Wiki links]]` show as broken and do nothing.
  - `![[...]]` embeds work only for an image file at that exact path; other embeds show a placeholder.
  - A link to a heading in another file (`other.md#section`) doesn't open; Typose says "This link has no supported destination".
  - Ctrl+clicking a link to a file that's already open opens it again in a second tab.
  - Links to files on another drive, or outside the folder you opened, don't open.
  - Links to PDFs and other files Typose can't show don't open them in their own app; Typose says it can't open them.
  - A link opens only a Markdown, `.txt`, CSV or TSV file. A link to a `.json`, `.jsonl`, `.yaml` or `.log` file doesn't open it, though Typose can show those files; the message includes "local links support only Markdown, TXT, CSV and TSV files". Open that file from the folder or with Open file… instead.
  - A link in a Transcript view doesn't open. For a link to a local file the message includes "local links require a Markdown source"; open that file from the folder or with Open file… instead.
- Quick open searches only the first 3,500 files and subfolders of each open folder (1,500 each when 16 folders are open), so files deep in a large folder may not appear.
- You can open at most 16 folders, and the sidebar loads at most 4,096 entries of a folder. The messages for both call it a "demo limit".
- A folder you add that is already in the sidebar is listed twice.
- A folder that holds a file or folder whose name isn't valid Unicode can't be listed in the sidebar; the message includes "directory name is not Unicode".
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
- The status line keeps its last message on every tab until another message replaces it, and doesn't say which file it is about.
- When an image or a link's target is missing, the message includes the system's own error text, such as "io: The system cannot find the file specified. (os error 2)".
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

## 0.1.1

A fix release, still a pre-release for Windows x64, and still not code-signed. Install `Typose-0.1.1-setup.exe`, over 0.1.0 if you have it, or unzip `Typose-0.1.1-win-x64.zip` into a new folder and run `Typose.exe`.

- **`typose.cmd` is no longer in the package.** 0.1.0 shipped it in `resources\bin`. Run from PowerShell with a file name that contains `&` and no space, it ran the rest of the name as a command. Nothing put it on PATH. On Windows the command line is `Typose.exe -- <path>…`. Installing 0.1.1 over 0.1.0 removes it. Unzipping 0.1.1 doesn't: if you unzipped 0.1.0, delete that folder, or at least its `resources\bin\typose.cmd`. If you copied `typose.cmd` anywhere else, delete the copy.
- After a restart with a JSON, JSONL or YAML file open, or a quick switch away from one, the status line no longer says "Structured view unavailable · memory budget is full" when memory isn't short. In those cases the grid and the YAML tree no longer report a full budget either. A Markdown file's Rendered tab no longer stays off with "Typose's memory budget is full" when memory isn't short.
- The installer no longer leaves a 112 MB copy of itself in `%LOCALAPPDATA%\typose-updater`. Installing 0.1.1 over 0.1.0 removes 0.1.0's copy. If you have already uninstalled 0.1.0, delete that folder yourself.
- Typose now takes a file's identity and its contents from one open of the file. In 0.1.0, a file of the same length swapped in at that path while Typose opened it, and swapped back out before Typose first read it, could be shown in the first one's place.
- Code in Typose's own window can no longer write to the clipboard without a Copy command. Nothing in 0.1.0 is known to have done so.

### Known issues

- Typose isn't code-signed. SmartScreen shows "Unknown publisher": select **More info**, then **Run anyway**. On a PC with Smart App Control turned on, Windows may block Typose, with no way to allow it.
- On a PC with 8 GB of RAM, a Markdown file larger than about 7 MB opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full".
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Links:
  - `[[Wiki links]]` show as broken and do nothing.
  - `![[...]]` embeds work only for an image file at that exact path; other embeds show a placeholder.
  - A link to a heading in another file (`other.md#section`) doesn't open; Typose says "This link has no supported destination".
  - Ctrl+clicking a link to a file that's already open opens it again in a second tab.
  - Links to files on another drive, or outside the folder you opened, don't open.
  - Links to PDFs and other files Typose can't show don't open them in their own app; Typose says it can't open them.
- Quick open searches only the first 3,500 files and subfolders of each open folder (1,500 each when 16 folders are open), so files deep in a large folder may not appear.
- You can open at most 16 folders, and the sidebar loads at most 4,096 entries of a folder. The messages for both call it a "demo limit".
- HTML files open as source text, not as web pages.
- Each Ctrl+scroll step zooms by 10%, however small the movement, so a touchpad pinch jumps quickly between 50% and 200%.
- If Reopen closed tab, Back, or opening a file from a folder fails (for example because that file was deleted) just as a YAML file's Tree is being prepared, the YAML file's Tree tab can stay at "Preparing Tree…". Reload the YAML file (Ctrl+R), or select another file's tab, then the YAML file's tab again.
- If Reopen closed tab, Back, or opening a link or a file from a folder fails just as a Markdown file's images or diagrams, or a transcript's items, are loading, some images can say "Memory budget is full", a diagram or formula can stay as its source text, and transcript items can say the memory budget is exceeded, though memory isn't short. Select another file's tab, then this one again.
- Typose doesn't follow a file that another program is still writing. It shows the file as it was when opened. Once the file has changed, the next time Typose reads more of it (scrolling to lines it hasn't shown yet, or preparing a JSONL file's Rows and Table) it stops with "Changed on disk · Reload (Ctrl+R)", and the lines it hadn't read stay blank. Press Ctrl+R to read the file again; that holds until the file changes again. A file written many times a second (100 lines a second in a test) can't be read to its end: each reload is stopped again at once, a `.jsonl` opens in Raw with Rows and Table off, and 2 of 10 opens and reloads failed with "Can't open … frozen: changed on disk", where Ctrl+R tries again.
- The status line keeps its last message on every tab until another message replaces it, and doesn't say which file it is about.
- When an image or a link's target is missing, the message includes the system's own error text, such as "io: The system cannot find the file specified. (os error 2)".
- In Raw, a file whose lines are very long runs of emoji can freeze the window when it first opens: 1.8 seconds on a Core i7-12700K for a test file of 40 lines, each about 30,000 UTF-16 units of emoji, and longer on a slower PC.
- Printing:
  - Printed Markdown leaves out images and task checkboxes. Mermaid diagrams do print.
  - A document printed with Microsoft Print to PDF has no selectable text and is large: 2,000 lines of plain text made a 34-page, 17.7 MB PDF.
  - A print job over 1,000 pages is refused.

## 0.1.0

The first release, a pre-release for Windows x64. It is not code-signed.

- Install it for the current user, without an administrator prompt, with `Typose-0.1.0-setup.exe`, or unzip `Typose-0.1.0-win-x64.zip` and run `Typose.exe`.
- The installer adds Typose to **Open with** for Markdown, text, log, CSV, TSV, JSON, JSONL and YAML files. It never sets Typose as their default app. A type you've chosen an app for keeps it; for a type you haven't, Windows may open Typose or ask which app to use. Uninstalling removes Typose from Open with.
- Read rendered Markdown with tables, math, Mermaid diagrams and supported images; browse CSV and TSV in a grid; expand JSON and YAML as a tree; browse JSONL by row, with a Transcript view for Claude Code sessions and OpenAI chat records; read, search and jump to a line of any text file in Raw.
- Open a file or a folder, and keep related files side by side.
- Typose reads files without changing them, and makes no network requests.

### Known issues

- Typose isn't code-signed. SmartScreen shows "Unknown publisher": select **More info**, then **Run anyway**. On a PC with Smart App Control turned on, Windows may block Typose, with no way to allow it.
- On a PC with 8 GB of RAM, a Markdown file larger than about 7 MB opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full".
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Links:
  - `[[Wiki links]]` show as broken and do nothing.
  - `![[...]]` embeds work only for an image file at that exact path; other embeds show a placeholder.
  - A link to a heading in another file (`other.md#section`) doesn't open; Typose says "This link has no supported destination".
  - Ctrl+clicking a link to a file that's already open opens it again in a second tab.
  - Links to files on another drive, or outside the folder you opened, don't open.
  - Links to PDFs and other files Typose can't show don't open them in their own app; Typose says it can't open them.
- Quick open searches only the first 3,500 files and subfolders of each open folder (1,500 each when 16 folders are open), so files deep in a large folder may not appear.
- You can open at most 16 folders, and the sidebar loads at most 4,096 entries of a folder. The messages for both call it a "demo limit".
- HTML files open as source text, not as web pages.
- Each Ctrl+scroll step zooms by 10%, however small the movement, so a touchpad pinch jumps quickly between 50% and 200%.
- After Typose restarts with a JSON, JSONL, or YAML file open, or when you switch quickly away from one, the status line can read "Error: Structured view unavailable · memory budget is full" although memory isn't short. The file shows normally when you select its tab again.
- The status line keeps its last message on every tab until another message replaces it, and doesn't say which file it is about.
- When an image or a link's target is missing, the message includes the system's own error text, such as "io: The system cannot find the file specified. (os error 2)".
- In Raw, a file whose lines are very long runs of emoji can freeze the window when it first opens: 1.8 seconds on a Core i7-12700K for a test file of 40 lines, each about 30,000 UTF-16 units of emoji, and longer on a slower PC.
- Printing:
  - Printed Markdown leaves out images and task checkboxes. Mermaid diagrams do print.
  - A document printed with Microsoft Print to PDF has no selectable text and is large: 2,000 lines of plain text made a 34-page, 17.7 MB PDF.
  - A print job over 1,000 pages is refused.
