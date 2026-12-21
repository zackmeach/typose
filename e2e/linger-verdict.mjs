// Whether a close that outlived its 15 s bound is recorded instead of failed (AGENTS.md rule 2; `settleLinger` in linger.ts).
// Only the mild form on a hosted macOS or Windows runner is: the app logged its quit with code 0, exited by itself with
// code 0 and no signal within the wait `exitedMeanwhile` gives it, no descendant but its crash handler was alive at the
// diagnostic, and the debugger wait isn't in stderr (not even after the diagnostic). Anything else fails on every system.
// The mild form has a known cause outside the app (issue 115): a process can't end while one of its threads is ready
// to run but gets no turn, and on a busy machine Chromium's background-priority threads get none for seconds. Linux
// gives them their turn (0.1 s from quit to exit on a loaded hosted runner), so a slow close there still fails.

/**
 * `f`: `pid`, `quit` ({code}, or null), `waiting` (stderr showed the debugger wait), `late` (it showed it only after the
 * diagnostic), `tree` (the pid and its descendants at the diagnostic, each with its `line`, or null if unreadable), `exit` (its exit status if it ended by itself, else null)
 * and `summary` (the failure message's parenthesis). Returns the annotation text, or null where the close still fails.
 */
export function slowCloseNote(f, platform = process.platform, ci = Boolean(process.env.CI)) {
  // While a process ends, its crash handler is still its child (Windows).
  const alone = f.tree !== null && f.tree.every((p) => p.pid === f.pid || /--type=crashpad-handler\b/.test(p.line ?? ''))
  const mild = f.exit?.code === 0 && f.exit.signal === null && f.quit?.code === 0 && !f.waiting && !f.late && alone
  if (!ci || (platform !== 'darwin' && platform !== 'win32') || !mild) return null
  return `pid ${f.pid} didn't exit within 15 s of its close, and exited by itself later; recorded, not failed, on a hosted runner (${f.summary})`
}
