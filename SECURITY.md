# Security

## Reporting a vulnerability

Use GitHub's private reporting: open the Security tab of this repository and choose **Report a vulnerability**. Do not open a public issue for a vulnerability.

## What is in scope

Typose treats every file it opens as untrusted. Anything an opened file can make Typose do that it should not is in scope:

- Run script.
- Reach the network.
- Read or write outside what the user opened.
- Crash the core repeatedly.

## What Typose promises

- It makes no network requests. Every request except the app's own `typose:` scheme, `data:` and `blob:` is cancelled, and an end-to-end test reads a NetLog to check that nothing leaves the machine.
- It opens files read-only.
- On Windows, a relative link or image in a file opened by itself, or in a file opened through its links, reaches that first file's folder and the folders below it. Any other link or image to a local file opens only if the file lies inside a folder added to the sidebar.
- It sanitizes raw HTML in Markdown in the Rust core, against an allowlist of tags and attributes.
- Crash reports stay on the machine.
- It has no auto-update.

## Supported versions

Only the newest release, pre-releases included, and `main` are supported.
