# Changelog

## 0.2.1

Still a pre-release for Windows x64, and still not code-signed. Install `Typose-0.2.1-setup.exe`, over an earlier version if you have one, or unzip `Typose-0.2.1-win-x64.zip` into a new folder and run `Typose.exe`.

- **A link says why it didn't open.** When the file behind a link can't be opened, the card you clicked says why, whether you clicked, Ctrl+clicked or Shift+clicked: "Cannot open link · permission denied", for example, or "Cannot open link · Typose's memory budget is full. Close a file, then try again". So does a tool call's path in a Transcript. A link in a Transcript's messages says "Typose doesn't open links in a Transcript's messages yet".
- **Ctrl+click on a tool call's path selects an open tab.** Ctrl+clicking the path of a file already open in that card selects its tab, as for a Markdown link. Shift+click selects the file's tab in the side card. A tab that says "Changed on disk" isn't selected: the click opens the file as it is now in a second tab. Ctrl+Shift+click opens a tab, not the side card.
- **"File grew · Refresh" stays until you refresh.** Rendered Markdown, a CSV or TSV Grid and a JSON Tree whose file grew still say so after you show another tab and come back.
- **A file that fails to open leaves the one on screen alone.** When Reopen closed tab or Back fails, or a file from a link or the sidebar doesn't open, a Tree, images, diagrams or Transcript items that were loading on screen finish loading. Copy, Save image as… and Print, chosen while another file is opening, wait for it, and go ahead if it doesn't open. If the new file takes the old one's place, nothing is copied or saved, and Print says "Print cancelled · what it was printing is no longer on screen".
- **Reading doesn't wait for other files' indexes.** While several large CSV, JSON or JSONL files are being indexed, the text of another open file still loads as you scroll.
- **Reopen closed tab fills a tab that shows an error.** When a tab for the same file, opened by itself, is there but shows that the file couldn't be opened, or that Typose's core stopped, Ctrl+Shift+T opens the file in that tab.
- **The sidebar says when a file is stored online only, or is a link.** A click on a `.md` file, say, that is stored online only, or that is a symbolic link or junction, shows a sheet that says "‹name› is stored online only, or is a link", with the file's full path. Open with… and Show in Explorer, from the sidebar or from a link in a document, refuse a path that goes through a symbolic link or junction: "Typose doesn't hand off a file reached through a symbolic link or junction".
- **Open with… takes `.jsonc` and `.ndjson` files.**
- **Memory messages say what was refused.** When the memory budget is full, Typose says "Cannot close card", "Cannot close preview" or "Cannot move tab", then "· Typose's memory budget is full". A JSONL file whose indexing was stopped by the memory budget says so after its line counts, with "Reload (Ctrl+R)".
- **Quick open says what it left out**, after a folder's file count: "1 name Typose can't show is left out" or "N names Typose can't show are left out".
- **Diagrams have more room.** A drawn Mermaid diagram gets the full width of its block, so a wide one is drawn larger, and a Gantt chart is laid out to that width. A small diagram keeps its size. A diagram longer than 32,768 characters says so in its tooltip.
- **Electron 45.8.2**, with Chromium 156.0.8078.159 and Node 24.24.0.
- **Smaller changes.** When the sheet for a file Typose doesn't open is closed, the keyboard focus goes back to where it was; if that was a menu or the command palette, it goes to the file's tab, or to its row in the sidebar. A nested folder's "Loading…" and error lines are indented with the folder. To a screen reader, a tool call's input in a Transcript is a tree, as JSON and YAML Trees are (since 0.2.0).

### Known issues

- Typose isn't code-signed. SmartScreen shows "Unknown publisher": select **More info**, then **Run anyway**. On a PC with Smart App Control turned on, Windows may block Typose, with no way to allow it.
- On a PC with 8 GB of RAM, a large Markdown file opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full". How large depends on the length of its paragraphs. In a test, Rendered was on up to the first size and off at the second: paragraphs of about 85 bytes, 1.5 MB and 1.55 MB; 130 bytes, 2 MB and 2.5 MB; 200 bytes, 3.1 MB and 3.2 MB; about 4 KB, 6 MB and 6.5 MB. With 300-byte paragraphs it was still on at 4 MB, the largest size tried.
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Mermaid diagrams:
  - A diagram too large to draw takes up to 5 seconds to be stopped, and diagrams draw one at a time, so the diagrams after it wait. The window answers meanwhile.
  - A kanban diagram with a card whose id is its column's, or two columns each holding a card with the other's id, shows its source. Its problem marker's tooltip says "Diagram source kept · a group in it contains itself".
  - A diagram longer than 32,768 characters shows its source. Its tooltip says "Diagram source kept · longer than 32,768 characters".
- Links:
  - `[[Wiki links]]` show as broken and don't open.
  - `![[...]]` embeds work only for an image file at that exact path; other embeds show a placeholder.
  - A link to a heading in another file (`other.md#section`) opens that file at its top, not at the heading.
  - A link to a heading in the same file that writes the file's own name (`README.md#usage` inside `README.md`) doesn't jump to the heading: a click or Shift+click opens the file again, at its top. A link written as `#usage` jumps.
  - Ctrl+clicking a link, or a tool call's path in a Transcript, to a file that's already open opens it again in a second tab when the link writes its path differently from the tab, for example in another letter case. A tool call's path also does when the open tab says "Changed on disk".
  - A tool call's path is a link only when it is an absolute Windows path with a drive letter (`C:\…` or `C:/…`) to a file of a type Typose opens. Other paths, such as `/home/…` or `\\server\…`, stay text.
  - A link or image to a file that isn't inside a folder open in the sidebar doesn't open, unless it is a relative one that stays in the folder of a file opened by itself, or below it. Typose says "Not inside an open folder · add its folder to open it".
  - From a file in a folder open in the sidebar, a relative link or image that leads out of that folder doesn't open, even into another open folder; the message includes "local path escapes the selected folder". Write it as an absolute path (`file:///C:/…`) instead.
  - A link in a Transcript's messages doesn't open. Typose says "Typose doesn't open links in a Transcript's messages yet"; open a local file from the folder or with Open file… instead.
- Quick open searches only the first 3,500 files and subfolders of each open folder (1,500 each when 16 folders are open), so files deep in a large folder may not appear. It also leaves out names Typose can't show, and says how many, except in a folder past that limit.
- You can open at most 16 folders, and the sidebar loads at most 4,096 entries of a top-level folder.
- A folder you add that is already in the sidebar is listed twice.
- A file stored online only, or reached through a symbolic link or junction, doesn't open from the sidebar, from a link or from a tool call's path, and an image there isn't shown. A link to one says "Cannot open link · reparse and cloud-backed paths are not supported". Quick open leaves such files out without saying so. Open with… and Show in Explorer, from the sidebar or from a link in a document, refuse a path that goes through a symbolic link or junction. Open such a file from File Explorer instead; links and images in a Markdown file opened through a symbolic link or junction don't work.
- HTML files open as source text, not as web pages.
- Each Ctrl+scroll step zooms by 10%, however small the movement, so a touchpad pinch jumps quickly between 50% and 200%.
- If you close a tab and open its file again, and the file then changes on disk, Reopen closed tab says "Cannot reopen · frozen: changed on disk", and the tabs closed before that one can't be reopened. Reload the file's open tab (Ctrl+R), then try again. A closed file that can't be opened any more, such as a deleted one, holds back the tabs closed before it in the same way; "Clear recently closed tabs" in the File menu clears them all.
- A file another program is still writing is followed only while it grows at its end. Raw, and a JSONL file's Rows, Table and Transcript, follow it; Grid, Tree and Rendered keep what they built and say "File grew · Refresh". Following stops with "Changed on disk · Reload (Ctrl+R)" when the file is cut shorter, deleted, replaced by another file at its path (as when a log is rotated), rewritten at its old end, or given a new modified time at the same size; press Ctrl+R to read it again. When the memory budget can't hold the growth, the card keeps what it had and says "Can't follow · memory budget is full · Retry". On Windows, a file on a network share (a UNC path, a mapped network drive, or a link to either) isn't checked on the timer: it grows only when Typose next reads from it, for example as you scroll. A file that opened as "Empty file" stays so; press Ctrl+R once it has lines.
- Files opened from WSL through `\\wsl.localhost\…` or `\\wsl$\…` count as files on a network share. You can open one, but it isn't followed: press Ctrl+R to see new lines. After a restart, its tab waits for you to press Retry. A WSL folder can't be added to the sidebar, and in a Markdown file there, links and images that point to other local files don't work.
- If a file grew before you first selected its tab, "File grew · Refresh" can show over text that is already up to date. Refresh clears it.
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
  - Closing Typose's print sheet, with Escape or Cancel, doesn't close the Windows print dialog, and choosing Print there still prints. Choose Cancel in that dialog before you print again: while it is open, another print gets no dialog of its own. From Raw, that print ends with "Print dialog closed" and nothing is printed; from Rendered Markdown, it waits until the first dialog is closed.
  - Save image as… or Save as image…, chosen while a print is being prepared or sent, or while another file is opening, is refused with "Saving needs a click or key press on a Typose control" if that is still going a minute later (the print dialog left open, say). Choose it again once it is done.
  - If you switch to another view or tab while Print is waiting behind a Save as image… or Copy as image that is still drawing a diagram, nothing is printed: Typose says "Print failed · The Markdown print range is no longer available" after a switch of view, or "Print cancelled · what it was printing is no longer on screen" after a switch of tab. Print again.
- Uninstalling Typose while another program, such as a terminal, has Typose's install folder as its current folder takes about 10 seconds longer, with nothing on screen, and leaves the empty folder behind. Delete the folder once that program has let go of it.

## 0.2.0

Still a pre-release for Windows x64, and still not code-signed. Install `Typose-0.2.0-setup.exe`, over an earlier version if you have one, or unzip `Typose-0.2.0-win-x64.zip` into a new folder and run `Typose.exe`.

- **Diagrams draw in a process of their own.** Mermaid draws in a hidden window with a process of its own, one diagram at a time, and the Typose window keeps answering while it draws. That process isn't counted against Typose's memory budget: its own stops bound it. A draw is stopped after 5 seconds, or once its process is seen past 512 MiB of memory; that is read every 250 ms, so a fast-growing draw is stopped somewhat past 512 MiB. A drawing larger than 16 MiB is refused. In each case the diagram shows its source, and its problem marker's tooltip says why ("Diagram source kept · stopped after 5 s", "· stopped at 512 MiB" or "· drawing larger than 16 MiB"). After a stop, the next diagram draws in a new process.
- **Large block diagrams draw.** A block diagram of more than 200 blocks, or nested more than 10 deep, draws instead of showing its source, and so does a diagram with `%%{` written straight after a letter, digit or colon. One too large to draw is stopped as above.
- **Tool-call paths are links.** In a Transcript, a field of a tool call's input whose whole value is an absolute path to a file Typose opens, such as a `Read` call's `file_path`, is a link. A click peeks at the file, Ctrl+click opens it in a tab and Shift+click opens it to the side, as for a Markdown link. It opens when the file lies inside a folder open in the sidebar; otherwise the click says "Not inside an open folder · add its folder to open it".
- **Links open what the sidebar opens.** A local link in Rendered Markdown opens every type the folder sidebar opens: JSON, JSONL, YAML and log files in their own views, and scripts such as `.ps1`, `.py` or `.sh` as text. A link to any other file shows the sheet the sidebar shows for it, with the file's full path, Show in Explorer and, for a type Open with… takes, such as a PDF or a picture, Open with…. A link to a heading in another file (`other.md#section`) opens that file at its top, and says "Typose doesn't jump to a heading in another file yet".
- **Absolute links and images open through open folders.** A link or image written as an absolute path (`file:///C:/…`) opens only when the file lies inside a folder open in the sidebar, whichever file it is in, so a file in one open folder can link to a file in another. Otherwise it says "Not inside an open folder · add its folder to open it". Once you add the folder, a link opens on its next click; an image shows after Reload (Ctrl+R).
- **A file opened by itself reaches its own folder.** In a Markdown file opened by itself (from File Explorer, Open file… or a drop) that isn't inside a folder open in the sidebar, a relative link or image reaches that file's folder and the folders below it, and so do the files opened through its links. A link above that folder (`../`) opens once a folder that holds it is open in the sidebar; until then it says "Not inside an open folder · add its folder to open it".
- **Ctrl+click selects an open tab.** Ctrl+clicking a link to a file already open in that card selects its tab instead of opening a second one. Shift+click selects the file's tab in the side card.
- **A message belongs to its tab.** A message about one tab, such as a link that didn't open, shows only on that tab, until another message replaces it or that tab opens a file again.
- **Read errors in plain words.** When a file, image or link target can't be read, the message says why in Typose's words, "file not found", "permission denied" or "the file could not be read (system code N)", in place of the system's own.
- **HTML, SVG and XML files ask first.** Open with… on an `.html`, `.svg` or `.xml` file, wherever it is offered, shows a sheet first: "Open ‹name› in another app?", with the file's full path, Open with…, Show in Explorer and Cancel. Open with… on a file that is no longer there says "File not found at ‹path›".
- **The sidebar takes `.jsonc` and `.ndjson`.** Such a file in the sidebar or in quick open opens in Typose, in the JSON or JSONL views.
- **The sidebar says what it hides.** A folder that holds a name Typose can't show, such as one that isn't valid Unicode, lists the rest, and says under its entries "1 name Typose can't show is hidden" or "N names Typose can't show are hidden".
- **The folder limits say what they are.** In place of "demo limit", each says what to do: at most 16 folders can be open ("remove one before adding another"), and at most 64 listings can be pending and 4,096 entries loaded per top-level folder ("remove the top-level folder and add it again"). The sizes are unchanged.
- **Typose has its own icon.** The app, its taskbar button, the setup program, and the Start menu and desktop shortcuts show a white T on a blue tile in place of Electron's icon.
- **Smaller changes.** A wiki link's tooltip and click say "Typose doesn't follow wiki links yet". A file named exactly like a type, with no dot (such as `md` or `txt`), is listed in the sidebar as a file Typose doesn't show, and quick open leaves it out. When one view replaces another, as in a link preview of a JSON file that switches from Raw to Tree, the new view takes the keyboard focus, so Escape closes the preview at any moment. The setup program and its Start menu and desktop shortcuts carry a one-line description of Typose.

### Known issues

- Typose isn't code-signed. SmartScreen shows "Unknown publisher": select **More info**, then **Run anyway**. On a PC with Smart App Control turned on, Windows may block Typose, with no way to allow it.
- On a PC with 8 GB of RAM, a large Markdown file opens as plain text only: its Rendered tab stays off, with "Typose's memory budget is full". How large depends on the length of its paragraphs. In a test, Rendered was on up to the first size and off at the second: paragraphs of about 85 bytes, 1.5 MB and 1.55 MB; 130 bytes, 2 MB and 2.5 MB; 200 bytes, 3.1 MB and 3.2 MB; about 4 KB, 6 MB and 6.5 MB. With 300-byte paragraphs it was still on at 4 MB, the largest size tried.
- When Typose's memory budget is full, another file won't open ("Typose's memory budget is full. Close a file, then Retry."). Typose doesn't close files to make room.
- In Rendered Markdown, HTML comments and most HTML tags, such as `<div>` or `<p align="center">`, show as literal text.
- WebP images, and images over 8 MiB, show a placeholder instead of the picture.
- Task-list checkboxes (`- [x]`, `- [ ]`) are drawn in faint grey, so done and not-done items are hard to tell apart.
- Mermaid diagrams:
  - A diagram too large to draw takes up to 5 seconds to be stopped, and diagrams draw one at a time, so the diagrams after it wait. The window answers meanwhile.
  - A kanban diagram with a card whose id is its column's, or two columns each holding a card with the other's id, shows its source. Its problem marker's tooltip says "Diagram source kept · a group in it contains itself".
  - A diagram of 32,768 characters or more shows its source. Its tooltip says "Diagram source kept · rendering budget exceeded", not that the diagram is too long.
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
