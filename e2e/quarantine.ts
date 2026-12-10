// Tests known to fail on CI, skipped there until `expires` (an ISO date). An entry past its date fails the config load, so a
// quarantine is fixed or renewed on purpose, never forgotten. `os` is a process.platform value; omit it for every OS.
// An entry is for a test that failed its try and its retry in one run, or was flaky in two runs. A test that is flaky
// once fails its job (failOnFlakyTests); re-run that job.
export const quarantine: { title: string; os?: NodeJS.Platform; reason: string; expires: string }[] = [
  // Failed its try and its retry on Windows in run 48337660057 (2026-12-09, job 148423049614). Each time the test's steps
  // passed, and the app then took more than 15 s to exit after its close (quit logged 13.2 s and 13.1 s earlier, code 0).
  // The next test's first try did the same, and the three tests before it each took about 18 s longer than in the run
  // before: six launches in a row were slow to exit on that runner. Not explained as a fault of the test. Not yet found.
  {
    title: 'a branch whose first record is a hidden tool result is labelled and anchored by what it shows (F6)',
    os: 'win32', reason: 'the app took more than 15 s to exit after its close, on the try and the retry', expires: '2026-12-30'
  }
]
