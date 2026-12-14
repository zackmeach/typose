// Whether a close that outlived its 15 s bound is recorded instead of failed (AGENTS.md rule 2; `settleLinger` in linger.ts).
// Only the mild form on a hosted runner is: the app logged its quit with code 0, exited by itself with code 0 and no
// signal within the wait `exitedMeanwhile` gives it, left no descendant alive, and the debugger wait isn't in stderr
// (not even after the diagnostic). Anything else fails on every system, and so does the mild form off CI.
// The mild form is the system's doing, not the app's (issue 115): a process can't end while one of its threads is
// ready to run but gets no turn, and on a busy machine Chromium's background-priority threads get none for seconds.

/** `pid`, if listed in `all` (`pid` and `ppid` each), and its descendants. */
export function family(all, pid) {
  const ids = new Set([pid])
  for (let grew = true; grew; ) {
    grew = false
    for (const p of all) {
      if (ids.has(p.ppid) && !ids.has(p.pid)) {
        ids.add(p.pid)
        grew = true
      }
    }
  }
  return all.filter((p) => ids.has(p.pid))
}

/**
 * Of a process that ended by itself: those of its descendants that are still alive, or null if a list is missing.
 * `was` is its family when the diagnostic ran and `all` every process now. An orphan keeps its pid but not its parent
 * (macOS, Linux), so `was` finds it; one still tied to the pid (Windows keeps a dead parent's pid) is found in `all`.
 */
export function leftBehind(was, all, pid) {
  if (!was || !all) return null
  const kin = new Set([...was, ...family(all, pid)].map((p) => p.pid))
  return all.filter((p) => p.pid !== pid && kin.has(p.pid))
}

/**
 * `f`: `pid`, `quit` ({code}, or null), `waiting` (stderr showed the debugger wait), `late` (it showed it only after the
 * diagnostic), `tree` (the pid and its descendants, or, once it has ended by itself, those of its descendants that are still alive; null if unreadable), `exit` (its exit status if it ended by itself, else null)
 * and `summary` (the failure message's parenthesis). Returns the annotation text, or null where the close still fails.
 */
export function slowCloseNote(f, ci = Boolean(process.env.CI)) {
  const mild = f.exit?.code === 0 && f.exit.signal === null && f.quit?.code === 0 && !f.waiting && !f.late && f.tree !== null && f.tree.every((p) => p.pid === f.pid)
  if (!ci || !mild) return null
  return `pid ${f.pid} didn't exit within 15 s of its close, and exited by itself later; recorded, not failed, on a hosted runner (${f.summary})`
}
