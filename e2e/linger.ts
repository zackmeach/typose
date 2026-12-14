// What a launch that outlives its close is doing, collected before the harness kills it (`finish` in app.ts,
// `closePackaged` in packaged.ts): whether it logged its quit, whether Electron said it was waiting for its inspector
// client to disconnect (dev layout only: the packaged build has no inspector), its process tree, and its threads where
// the OS lists them without extra tools. It never throws, and every command it runs is bounded: a diagnostic that hung
// a worker would be worse than none.
import { test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { family, leftBehind, slowCloseNote } from './linger-verdict.mjs'

/** The longest a call takes: its commands' timeouts (20 s at most) and a few file reads and writes. */
export const LINGER_BUDGET = 25_000
const WAITING = 'Waiting for the debugger to disconnect'
// First, lines marked `#` that the tree's parser skips: the pid's CPU time, whether it already has its exit code, and
// its threads, counted by state (and wait reason) and base priority. A process that has its exit code and one thread
// left, Ready at base priority 4, is ending and waits for that thread's turn (issue 115). Then one line per process: pid,
// parent pid, seconds since it started, command line. Win32_Process leaves state empty. The process list goes last so
// that the exit status is its own.
const winList = (pid: number) =>
  `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` +
  "if ($p) { '# CPU {0} s, {1} threads, has its exit code: {2}' -f [math]::Round($p.TotalProcessorTime.TotalSeconds, 2), $p.Threads.Count, $p.HasExited; $p.Threads | Group-Object { $(if ($_.ThreadState -eq 'Wait') { 'Wait/' + $_.WaitReason } else { [string]$_.ThreadState }) + ', base priority ' + $_.BasePriority } | ForEach-Object { '# threads {0}: {1}' -f $_.Name, $_.Count } }; " +
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}s {3}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { [int]((Get-Date) - $_.CreationDate).TotalSeconds } else { '?' }), $_.CommandLine }"

export interface Linger {
  pid: number
  /** The pid's `quit` record in its lifecycle log: its exit code, and how many ms before the call it was written. */
  quit: { code: unknown; ago: number } | null
  /** Whether stderr shows Electron's main process at exit, blocked until its inspector client disconnects. */
  waiting: boolean
  /** The pid, if still listed, and its descendants; null if the process list couldn't be read. */
  tree: { pid: number; ppid: number; line: string }[] | null
  /** What the failure message's last line says, inside its parentheses (`lingerError`). */
  summary: string
}

/** Runs a command, killed after `timeout` ms; how it went, and how long it took, as text, is in `report`. */
function run(cmd: string, args: string[], timeout: number): { ok: boolean; out: string; report: string } {
  const start = Date.now()
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 64 * 2 ** 20 })
  const how = `${r.error ? String(r.error) : `exit ${r.status ?? r.signal}`}, after ${Date.now() - start} ms`
  return { ok: !r.error && r.status === 0, out: r.stdout ?? '', report: `$ ${cmd} ${args.join(' ')}\n(${how})${r.stderr ? `\n${r.stderr.trim()}` : ''}` }
}

/** Every process, from one listing, or null if it couldn't be read. How the command went, and its `#` lines about `pid`, go to `notes`. */
function processes(pid: number, notes: string[]): NonNullable<Linger['tree']> | null {
  const list = process.platform === 'win32'
    ? run('powershell', ['-NoProfile', '-Command', winList(pid)], 20_000) // its one command; it took 10 s on a runner busy enough to slow a close
    : run('ps', ['-A', '-ww', '-o', 'pid=,ppid=,stat=,etime=,args='], 10_000)
  notes.push(list.report, ...list.out.split('\n').filter((line) => line.startsWith('#')).map((line) => line.trim()))
  if (!list.ok) return null
  return list.out.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\b/.exec(line)
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), line: line.trim() }] : []
  })
}

/**
 * Collects what `pid` is doing, from its profile `userData` and the `stderr` it wrote so far. Writes the details to
 * linger-<pid>.txt in the test's output, beside what `keepEvidence` keeps; returns them with a one-line summary.
 */
export function diagnoseLinger(pid: number, userData: string, stderr: string): Linger {
  const at = Date.now()
  const r: Linger = { pid, quit: null, waiting: stderr.includes(WAITING), tree: null, summary: '' }
  const notes: string[] = []
  const attempt = (what: string, f: () => void) => {
    try {
      f()
    } catch (e) {
      notes.push(`${what} failed: ${String(e)}`)
    }
  }
  let out = ''
  attempt('the output directory', () => mkdirSync((out = test.info().outputPath()), { recursive: true }))
  attempt('reading the lifecycle log', () => {
    for (const line of readFileSync(join(userData, 'logs', 'lifecycle.jsonl'), 'utf8').split('\n')) {
      let e: { t?: string; pid?: number; event?: string; code?: unknown } | null
      try {
        e = JSON.parse(line) as typeof e
      } catch {
        continue
      }
      if (e?.event === 'quit' && e.pid === pid) r.quit = { code: e.code, ago: at - Date.parse(String(e.t)) } // a line may parse to null
    }
  })
  attempt('listing processes', () => {
    const all = processes(pid, notes)
    r.tree = all && family(all, pid)
  })
  if (process.platform === 'linux') {
    attempt('listing threads', () => {
      const threads = run('ps', ['-L', '-o', 'pid=,lwp=,stat=,wchan:32=,comm=', '-p', r.tree?.map((p) => p.pid).join(',') || String(pid)], 10_000)
      notes.push(threads.report, threads.out)
    })
  }
  // No stacks on macOS: `sample <pid> 1` never finished within 20 s on a hosted runner, as the user or as root (runs
  // 43929207660, 43935222188 and 43940490578), so only thread states are listed.
  if (process.platform === 'darwin') {
    attempt('listing threads', () => {
      const threads = run('ps', ['-M', '-p', String(pid)], 10_000)
      notes.push(threads.report, threads.out)
    })
  }

  const quit = r.quit ? `quit logged ${(r.quit.ago / 1000).toFixed(1)} s earlier with code ${String(r.quit.code)}` : 'quit not logged'
  const seen = `stderr "${WAITING}": ${r.waiting ? 'seen' : 'not seen'}`
  const alive = r.tree ? `${r.tree.filter((p) => p.pid !== pid).length} descendant processes alive${r.tree.some((p) => p.pid === pid) ? '' : ', the pid itself not listed'}` : 'the process list failed'
  const file = `linger-${pid}.txt`
  let where = `details in ${file}`
  try {
    if (!out) throw new Error('no output directory')
    const columns = process.platform === 'win32' ? 'pid, parent pid, seconds since start, command line' : 'pid, parent pid, state, elapsed, command line'
    const tree = r.tree ? r.tree.map((p) => p.line) : ['(not listed)']
    writeFileSync(join(out, file), [`pid ${pid}, ${new Date(at).toISOString()}, ${process.platform}`, quit, seen, '', `Process tree (${columns}):`, ...tree, '', ...notes, '', 'stderr, last 4 KiB:', stderr.slice(-4096), ''].join('\n'))
  } catch (e) {
    where = `${file} not written: ${String(e)}`
  }
  r.summary = `${quit}; ${seen}; ${alive}; ${where}`
  return r
}

/** Under CI, how long after the diagnostic a close that logged a clean quit may take to end by itself (issue 115). */
const LATE_EXIT = 45_000

/**
 * The exit, if the process ends by itself. One the diagnostic hid by holding the event loop lands within 100 ms. Under
 * CI a close that logged its quit with code 0 gets `LATE_EXIT`: a busy machine ended such a process up to 29 s after
 * its quit, and what happened to it decides whether `settleLinger` records or fails it.
 */
export const exitedMeanwhile = <T>(exited: Promise<T>, r: Linger): Promise<T | null> =>
  Promise.race([exited, new Promise<null>((ok) => setTimeout(() => ok(null), process.env.CI && r.quit?.code === 0 && !r.waiting ? LATE_EXIT : 100))])

/**
 * The failure: its first clause is what CI annotations and records are searched by. `exited` says the process ended
 * by itself, during the diagnostic or the wait after it; `stderr`, read after both, may hold the waiting line that came in
 * meanwhile; `after` is what `settleLinger` found once it had ended.
 */
export function lingerError(r: Linger, exited: boolean, stderr: string, after = ''): Error {
  const late = !r.waiting && stderr.includes(WAITING) ? `; stderr "${WAITING}": first seen after the diagnostic` : ''
  return new Error(`pid ${r.pid} didn't exit within 15 s of its close, ${exited ? 'and exited by itself later' : 'and was killed'}\n(${r.summary}${after}${late})`)
}

/**
 * Ends a close that outlived its bound: throws `lingerError`, except that the mild form on a hosted runner (`slowCloseNote`)
 * is recorded as a test annotation, beside the diagnostic file, and the close then counts as clean. A process that ended
 * by itself is judged by what it left behind (`leftBehind`), from a second process list: while it was ending, its crash
 * handler was still its child (Windows).
 */
export function settleLinger(r: Linger, exit: { code: number | null; signal: string | null } | null, stderr: string): void {
  const late = !r.waiting && stderr.includes(WAITING)
  let left = r.tree
  let after = ''
  if (exit) {
    const notes: string[] = []
    left = null
    try {
      left = leftBehind(r.tree, r.tree && processes(r.pid, notes), r.pid)
    } catch (e) {
      notes.push(`listing processes failed: ${String(e)}`)
    }
    after = `; after it ended: ${left ? `${left.length} of its descendants alive` : 'the process list failed'}`
    try {
      appendFileSync(test.info().outputPath(`linger-${r.pid}.txt`), ['', `After it ended by itself (${JSON.stringify(exit)}), its descendants still alive:`, ...(left ? left.map((p) => p.line) : ['(not listed)']), '', ...notes, ''].join('\n'))
    } catch {
      // The verdict doesn't need the file.
    }
  }
  const note = slowCloseNote({ ...r, summary: r.summary + after, tree: left, late, exit })
  if (note === null) throw lingerError(r, exit !== null, stderr, after)
  test.info().annotations.push({ type: 'slow close', description: note })
  console.log(`::warning title=slow close::${note}`) // the job log and the run's annotations pick this line up
}
