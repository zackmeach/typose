// Tests known to fail on CI, skipped there until `expires` (an ISO date). An entry past its date fails the config load, so a
// quarantine is fixed or renewed on purpose, never forgotten. `os` is a process.platform value; omit it for every OS.
// An entry is for a test that failed its try and its retry in one run, or was flaky in two runs. A test that is flaky
// once fails its job (failOnFlakyTests); re-run that job.
export const quarantine: { title: string; os?: NodeJS.Platform; reason: string; expires: string }[] = [
  // Flaky on macOS in two runs, at two different steps. Run 46259585739 (2026-11-29): after the two-record file's third
  // record the card was on the Transcript lens, and the test looked for Rows. Run 47074320765 (2026-12-03): with the view
  // scrolled up, turn 4 moved 34 px when a record was appended (line 356 allows 1). Neither is explained as a fault of
  // the test: the second may be the view itself moving. Not yet found.
  {
    title: 'Transcript follows a growing Claude Code session: scrolled up it stays put, at the end it follows, a tool result written later nests under its open call, and a file of two records becomes a Transcript at its third',
    os: 'darwin', reason: 'scrolled up, a turn moved 34 px when a record was appended', expires: '2026-12-17'
  }
]
