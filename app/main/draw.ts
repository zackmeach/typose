// Mermaid draws out of the app page (brief §4.6): in a hidden window in its own in-memory session partition, so in a
// renderer process of its own, with no preload and no IPC. Main runs one job at a time there, and ends that process when
// a draw passes its time or memory; the next job starts a fresh one. No window exists until the first diagram.
import { DRAW_MEMORY, type DrawResult } from '../shared/protocol'

/** The drawing session: in memory (no `persist:`). Two partitions never share a renderer process. */
export const DRAW_PARTITION = 'typose-draw'

export interface DrawLimits {
  /** One draw, from main sending it, in ms. */
  time: number
  /** The drawing process's memory, in bytes: its private bytes on Windows, its working set elsewhere. */
  memory: number
  /** The `src` Mermaid drew, in bytes. */
  output: number
  /** The window's start, until its page (and Mermaid) has loaded, in ms. It isn't a draw's time. */
  startup: number
  /** How often main reads the drawing process's memory, in ms. */
  poll: number
}

export const DRAW_LIMITS: DrawLimits = { time: 5_000, memory: DRAW_MEMORY, output: 16 << 20, startup: 15_000, poll: 250 }

/** One drawing window, as the queue sees it. */
export interface Drawer {
  /** Settles once its page can draw. */
  readonly loaded: Promise<unknown>
  /** Settles once its process has ended, however it ended; never, if its window was closed first. */
  readonly gone: Promise<unknown>
  /** Its process's pid, read now; undefined once that process has gone or its window has closed. */
  pid(): number | undefined
  /** One job in its page, the source as base64 UTF-8: the page's answer, unchecked. */
  draw(source64: string, width: number): Promise<unknown>
  /** Closes its window at once, if it's still open. */
  close(): void
}

export interface DrawDeps {
  spawn(): Drawer
  /** The app window's renderer pid, which nothing here may end. */
  appPid(): number | undefined
  /** A process's memory in bytes, as `DrawLimits.memory` counts it, or undefined when it isn't running. */
  memory(pid: number): number | undefined
  /** Ends a process at once. */
  kill(pid: number): void
  limits?: Partial<DrawLimits>
  /** Told of each stop; the test-hooks build records them. */
  stopped?(stop: { reason: 'time' | 'memory'; pid: number }): void
}

const kept = (why: string): DrawResult => ({ ok: false, problem: `Diagram source kept · ${why}` })
const MiB = (bytes: number) => `${bytes / 2 ** 20} MiB`
const seconds = (ms: number) => `${ms / 1000} s`
/** The longest source the page sends (markdown-extras.ts) and the widest container. */
const MAX_SOURCE = 32_768
const MAX_WIDTH = 16_384

/** A page's answer, checked: a string `src` of at most `output` bytes, or the page's own reason, cut to 1,024 characters. */
export function checked(answer: unknown, output: number): DrawResult {
  const { src, problem } = (answer ?? {}) as { src?: unknown; problem?: unknown }
  if (typeof src === 'string') return Buffer.byteLength(src) > output ? kept(`drawing larger than ${MiB(output)}`) : { ok: true, src }
  return { ok: false, problem: typeof problem === 'string' ? problem.slice(0, 1024) : 'Mermaid did not return a sandboxed frame' }
}

/**
 * The drawing queue: one job at a time, on one lazily spawned window. A job past `time`, or whose process passes `memory`
 * at a poll, ends that process by its pid and closes the window. A process that ends on its own fails its job the same
 * way. Either way the next job spawns a fresh window. Before each job the drawing pid is compared with the app window's:
 * an equal one draws nothing, and its window is closed without ending the process.
 */
export function drawJobs(deps: DrawDeps): { draw(source: unknown, width: unknown): Promise<DrawResult>; close(): void } {
  const limits = { ...DRAW_LIMITS, ...deps.limits }
  let live: Drawer | undefined
  let starting: Promise<Drawer> | undefined
  let closed = false
  /** Its process by its pid, read now, unless that's no process (0 included), main's or the app window's; then its window,
   *  even if the kill throws (the process went between the read and the kill). */
  const end = (d: Drawer) => {
    if (live === d) {
      live = undefined
      starting = undefined
    }
    const pid = d.pid()
    if (pid !== undefined && Number.isInteger(pid) && pid > 0 && pid !== process.pid && pid !== deps.appPid())
      try { deps.kill(pid) } catch { /* already gone */ }
    d.close()
  }
  const ready = () => starting ??= new Promise<Drawer>((resolve, reject) => {
    const d = live = deps.spawn()
    const fail = (why: string) => {
      clearTimeout(timer)
      end(d)
      reject(kept(why))
    }
    const timer = setTimeout(() => fail(`the drawing process did not start within ${seconds(limits.startup)}`), limits.startup)
    // A process that ends, starting or later, takes its window with it; the next job spawns another.
    void d.gone.then(() => fail('the drawing process ended'))
    d.loaded.then(() => { clearTimeout(timer); resolve(d) }, () => fail('the drawing page did not load'))
  })
  const run = async (source: unknown, width: unknown): Promise<DrawResult> => {
    if (typeof source !== 'string' || source.length > MAX_SOURCE || !Number.isInteger(width) || (width as number) < 1 || (width as number) > MAX_WIDTH)
      return kept('refused')
    if (closed) return kept('the drawing process ended')
    let d: Drawer
    try { d = await ready() } catch (problem) { return problem as DrawResult }
    const pid = d.pid()
    if (pid === undefined || pid === deps.appPid()) {
      end(d)
      return kept(pid === undefined ? 'the drawing process ended' : 'no separate process to draw in')
    }
    return new Promise<DrawResult>(resolve => {
      let done = false
      const settle = (result: DrawResult, stop?: 'time' | 'memory') => {
        if (done) return
        done = true
        clearTimeout(timer)
        clearInterval(poll)
        if (stop) {
          deps.stopped?.({ reason: stop, pid })
          end(d)
        }
        resolve(result)
      }
      const timer = setTimeout(() => settle(kept(`stopped after ${seconds(limits.time)}`), 'time'), limits.time)
      const poll = setInterval(() => { if ((deps.memory(pid) ?? 0) > limits.memory) settle(kept(`stopped at ${MiB(limits.memory)}`), 'memory') }, limits.poll)
      void d.gone.then(() => settle(kept('the drawing process ended')))
      d.draw(Buffer.from(source, 'utf8').toString('base64'), width as number).then(
        answer => settle(checked(answer, limits.output)),
        () => { end(d); settle(kept('the drawing process ended')) })
    })
  }
  let tail: Promise<unknown> = Promise.resolve()
  return {
    draw(source, width) {
      const job = tail.then(() => run(source, width))
      tail = job.catch(() => {})
      return job
    },
    /** The app window has closed: the drawing window goes too, so the app can quit, and no job starts another. */
    close() {
      closed = true
      if (live) end(live)
    }
  }
}
