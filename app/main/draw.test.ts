import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DrawDeps, drawJobs } from './draw'

/** A stand-in drawing window: loaded at once, after `loadIn` ms, or never (null); its process ends only when told to. */
class FakeDrawer {
  loaded: Promise<void>
  gone: Promise<void>
  end!: () => void
  ended = false
  closed = false
  /** What its pid reads instead of `osPid`, as a renderer's reads 0 before its process launches and after it exits. */
  reads?: number
  jobs: { source: string; width: number; answer(value: unknown): void; fail(): void }[] = []
  constructor(readonly osPid: number, loadIn: number | null) {
    this.loaded = new Promise(ok => { if (loadIn === 0) ok(); else if (loadIn !== null) setTimeout(ok, loadIn) })
    this.gone = new Promise(ok => { this.end = () => { this.ended = true; ok() } })
  }
  pid() { return this.ended || this.closed ? undefined : this.reads ?? this.osPid }
  draw(source64: string, width: number) {
    return new Promise<unknown>((answer, fail) => this.jobs.push({ source: Buffer.from(source64, 'base64').toString('utf8'), width, answer, fail }))
  }
  close() { this.closed = true }
}

const SRC = 'data:text/html;base64,PHN2Zz4='

function setup(options: { loadIn?: number | null; appPid?: number; pids?: number[]; limits?: DrawDeps['limits']; killThrows?: boolean } = {}) {
  const drawers: FakeDrawer[] = [], killed: number[] = [], stops: unknown[] = []
  const memory = new Map<number, number>()
  let next = 0
  const jobs = drawJobs({
    spawn: () => { const d = new FakeDrawer(options.pids?.[next++] ?? 100 + drawers.length, options.loadIn === undefined ? 0 : options.loadIn); drawers.push(d); return d },
    appPid: () => options.appPid ?? 1,
    memory: pid => memory.get(pid),
    kill: pid => {
      killed.push(pid)
      if (options.killThrows) throw new Error('kill ESRCH')
      drawers.find(d => d.osPid === pid)?.end()
    },
    limits: options.limits,
    stopped: stop => { stops.push(stop) }
  })
  return { jobs, drawers, killed, stops, memory }
}

afterEach(() => { vi.useRealTimers() })

describe('draw jobs', () => {
  it('starts no window until the first job, then runs one job at a time on it', async () => {
    vi.useFakeTimers()
    const { jobs, drawers } = setup()
    expect(drawers).toHaveLength(0)
    const first = jobs.draw('flowchart LR\n  a --> b', 640), second = jobs.draw('pie\n  "x": 1', 640)
    await vi.advanceTimersByTimeAsync(0)
    expect(drawers).toHaveLength(1)
    expect(drawers[0].jobs.map(job => [job.source, job.width])).toEqual([['flowchart LR\n  a --> b', 640]])
    drawers[0].jobs[0].answer({ src: SRC })
    expect(await first).toEqual({ ok: true, src: SRC })
    await vi.advanceTimersByTimeAsync(0)
    expect(drawers[0].jobs).toHaveLength(2)
    drawers[0].jobs[1].answer({ problem: 'Parse error on line 2' })
    expect(await second).toEqual({ ok: false, problem: 'Parse error on line 2' })
    expect(drawers).toHaveLength(1)
  })

  it('stops a draw past its time by ending its process, and draws the next in a fresh one', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed, stops } = setup()
    const stuck = jobs.draw('spins', 640), next = jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(killed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await stuck).toEqual({ ok: false, problem: 'Diagram source kept · stopped after 5 s' })
    expect(killed).toEqual([100])
    expect(stops).toEqual([{ reason: 'time', pid: 100 }])
    expect(drawers[0].closed).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(drawers).toHaveLength(2)
    drawers[1].jobs[0].answer({ src: SRC })
    expect(await next).toEqual({ ok: true, src: SRC })
  })

  it('stops a draw whose process passes its memory at a poll', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed, stops, memory } = setup()
    const growing = jobs.draw('grows', 640)
    await vi.advanceTimersByTimeAsync(0)
    memory.set(100, 512 << 20)
    await vi.advanceTimersByTimeAsync(250)
    expect(killed).toEqual([]) // at the stop, not past it
    memory.set(100, (512 << 20) + 1)
    await vi.advanceTimersByTimeAsync(250)
    expect(await growing).toEqual({ ok: false, problem: 'Diagram source kept · stopped at 512 MiB' })
    expect(killed).toEqual([100])
    expect(stops).toEqual([{ reason: 'memory', pid: 100 }])
    expect(drawers[0].closed).toBe(true)
  })

  it('bounds the start on its own, so the start is not a draw’s time, and starts again for the next job', async () => {
    vi.useFakeTimers()
    const slow = setup({ loadIn: 4_000 })
    const job = slow.jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(4_000 + 4_000)
    slow.drawers[0].jobs[0].answer({ src: SRC })
    expect(await job).toEqual({ ok: true, src: SRC })
    const never = setup({ loadIn: null })
    const refused = never.jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await refused).toEqual({ ok: false, problem: 'Diagram source kept · the drawing process did not start within 15 s' })
    expect(never.killed).toEqual([100])
    expect(never.drawers[0].closed).toBe(true)
    void never.jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(0)
    expect(never.drawers).toHaveLength(2)
  })

  it('fails the job of a process that ends on its own, ends nothing by pid, and starts a fresh one for the next', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup()
    const job = jobs.draw('crashes', 640)
    await vi.advanceTimersByTimeAsync(0)
    drawers[0].end()
    expect(await job).toEqual({ ok: false, problem: 'Diagram source kept · the drawing process ended' })
    expect(killed).toEqual([])
    expect(drawers[0].closed).toBe(true)
    void jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(0)
    expect(drawers).toHaveLength(2)
  })

  it('draws nothing in a process the app window uses, and closes that window without ending the process', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup({ appPid: 7, pids: [7, 8] })
    expect(await jobs.draw('flowchart LR\n  a --> b', 640)).toEqual({ ok: false, problem: 'Diagram source kept · no separate process to draw in' })
    expect(drawers[0].jobs).toEqual([])
    expect(killed).toEqual([])
    expect(drawers[0].closed).toBe(true)
    const next = jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(0)
    drawers[1].jobs[0].answer({ src: SRC })
    expect(await next).toEqual({ ok: true, src: SRC })
  })

  it('checks what the page answers: a string src within 16 MiB, or its own reason, cut short', async () => {
    vi.useFakeTimers()
    const { jobs, drawers } = setup()
    const answers = [{ src: 'x'.repeat(16 << 20) }, { src: 'x'.repeat((16 << 20) + 1) }, { src: 5 }, '<iframe>', null, { problem: 'p'.repeat(5000) }]
    const results = answers.map(() => jobs.draw('flowchart LR\n  a --> b', 640))
    for (const [i, answer] of answers.entries()) {
      await vi.advanceTimersByTimeAsync(0)
      drawers[0].jobs[i].answer(answer)
    }
    expect((await Promise.all(results)).map(result => result.ok ? `src ${result.src.length}` : result.problem)).toEqual([
      `src ${16 << 20}`, 'Diagram source kept · drawing larger than 16 MiB', 'Mermaid did not return a sandboxed frame',
      'Mermaid did not return a sandboxed frame', 'Mermaid did not return a sandboxed frame', 'p'.repeat(1024)])
  })

  it('refuses a source or width out of bounds without starting a window', async () => {
    const { jobs, drawers } = setup()
    for (const [source, width] of [[5, 640], ['x'.repeat(32_769), 640], ['x', 0], ['x', 1.5], ['x', 16_385], ['x', '640']])
      expect(await jobs.draw(source, width)).toEqual({ ok: false, problem: 'Diagram source kept · refused' })
    expect(drawers).toHaveLength(0)
  })

  it('closes with the app window: ends a draw in flight, and starts no window after', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup()
    void jobs.draw('spins', 640)
    await vi.advanceTimersByTimeAsync(0)
    jobs.close()
    expect(killed).toEqual([100])
    expect(drawers[0].closed).toBe(true)
    expect(await jobs.draw('flowchart LR\n  a --> b', 640)).toEqual({ ok: false, problem: 'Diagram source kept · the drawing process ended' })
    expect(drawers).toHaveLength(1)
  })

  it('ends no process when the app window closes during a start whose pid reads 0, and closes the window', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup({ loadIn: null })
    void jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(0)
    drawers[0].reads = 0
    jobs.close()
    expect(killed).toEqual([])
    expect(drawers[0].closed).toBe(true)
  })

  it('ends no process when a draw fails before its process is reported gone, while its pid reads 0', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup()
    const job = jobs.draw('flowchart LR\n  a --> b', 640)
    await vi.advanceTimersByTimeAsync(0)
    drawers[0].reads = 0
    drawers[0].jobs[0].fail()
    expect(await job).toEqual({ ok: false, problem: 'Diagram source kept · the drawing process ended' })
    expect(killed).toEqual([])
    expect(drawers[0].closed).toBe(true)
  })

  it('closes the window when ending its process throws', async () => {
    vi.useFakeTimers()
    const { jobs, drawers, killed } = setup({ killThrows: true })
    void jobs.draw('spins', 640)
    await vi.advanceTimersByTimeAsync(0)
    expect(() => jobs.close()).not.toThrow()
    expect(killed).toEqual([100])
    expect(drawers[0].closed).toBe(true)
  })
})
