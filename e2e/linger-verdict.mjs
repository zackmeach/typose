// Whether a close that outlived its 15 s bound is recorded instead of failed (AGENTS.md rule 2; `settleLinger` in linger.ts).
// Only the mild form on a hosted macOS runner (the `quiet('darwin')` case in app.ts, false there) is: the app logged its
// quit with code 0, no descendant is alive, the debugger wait isn't in stderr (not even after the diagnostic), and the
// process had exited by the end of the diagnostic. Anything else fails on every system.

/**
 * `f`: `pid`, `quit` ({code}, or null), `waiting` (stderr showed the debugger wait), `late` (it showed it only after the
 * diagnostic), `tree` (the pid and its descendants, or null if unreadable), `exited` (it ended during the diagnostic)
 * and `summary` (the failure message's parenthesis). Returns the annotation text, or null where the close still fails.
 */
export function slowCloseNote(f, platform = process.platform, ci = Boolean(process.env.CI)) {
  const mild = f.exited && f.quit?.code === 0 && !f.waiting && !f.late && f.tree !== null && f.tree.every((p) => p.pid === f.pid)
  if (!ci || platform !== 'darwin' || !mild) return null
  return `pid ${f.pid} didn't exit within 15 s of its close, and exited during the diagnostic; recorded, not failed, on hosted macOS (${f.summary})`
}
