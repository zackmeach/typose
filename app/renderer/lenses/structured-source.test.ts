import { afterEach, expect, it, vi } from 'vitest'
import { prepareStructured } from './structured-source'
import { LensBudget } from './lens-budget'
import { CoreCallError, type CoreClient } from '../core'
import type { Opened } from '../../shared/protocol'

class WorkerStub {
  static created = 0
  onmessage?: (event: { data: unknown }) => void
  onerror?: (event: unknown) => void
  stopped = false
  constructor() { WorkerStub.created++ }
  postMessage(message: { id: number; method: string }) { queueMicrotask(() => this.onmessage?.({ data: { id: message.id, result: { root: { ordinal: 0, kind: 'object', span: { start: 0, end: 4 }, text: '', more: false, container: 1, children: 0 }, problems: [] } } })) }
  terminate() { this.stopped = true }
}
afterEach(() => { vi.unstubAllGlobals(); WorkerStub.created = 0 })
const opened = (size = 4): Opened => ({ doc: 1, gen: 1, format: 'yaml', size, encoding: 'utf-8', lines: 1, indexed: true, blank: false, firstPage: { items: [] }, reserved: 10, view: { session: 1, surface: 1, id: 1, doc: 1, gen: 1 } })
it('keeps Raw above the YAML byte ceiling without creating a worker or reading source', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const core = { call: vi.fn() } as unknown as CoreClient
  const source = await prepareStructured(core, opened((8 << 20) + 1), null, new AbortController().signal)
  expect(source.info.status).toBe('locked'); expect(source.info.reason).toContain('8 MiB'); expect(WorkerStub.created).toBe(0)
})
it('keeps Raw when the model floor is refused, before allocating parser input', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => false }, 1, 1, 1, 10, 10)
  const source = await prepareStructured({ call: vi.fn() } as unknown as CoreClient, opened(), budget, new AbortController().signal)
  expect(source.info.reason).toContain('memory budget'); expect(WorkerStub.created).toBe(0); expect(budget.snapshot().total).toBe(10)
})
it('waits out a hand-off that froze the model floor: no lock, no worker and no charge, until its display ends', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  budget.reloadReservation(10)
  const abort = new AbortController(), settled = vi.fn()
  const pending = prepareStructured({ call: vi.fn() } as unknown as CoreClient, opened(), budget, abort.signal)
  void pending.then(settled, settled)
  await new Promise(done => setTimeout(done, 0))
  expect(settled).not.toHaveBeenCalled()
  budget.invalidate(); abort.abort() // as `leave`, then the display's cleanup
  await expect(pending).rejects.toThrow('Cancelled')
  expect(WorkerStub.created).toBe(0); expect(budget.snapshot().total).toBe(10)
})
it('a Tree asked for while a hand-off that then fails froze the budget is built once it ends', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const core = { call: async (method: string) => method === 'sourceBytes' ? new TextEncoder().encode('a: 1') : true } as unknown as CoreClient
  const plan = budget.reloadReservation(10)
  let status = 'Preparing Tree…'
  void prepareStructured(core, opened(), budget, new AbortController().signal).then(source => { status = source.info.status })
  await new Promise(done => setTimeout(done, 0))
  expect([status, WorkerStub.created]).toEqual(['Preparing Tree…', 0])
  budget.cancelTransition(plan)
  await vi.waitFor(() => expect(status).toBe('ready'))
  expect(budget.snapshot().total).toBe(10 + (64 << 20) + 4 * 128)
})
it('adds the worker model and UI floors, then releases the worker floor on disposal', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const core = { call: async (method: string) => method === 'sourceBytes' ? new TextEncoder().encode('a: 1') : true } as unknown as CoreClient
  const source = await prepareStructured(core, opened(), budget, new AbortController().signal)
  expect(source.info.status).toBe('ready')
  await budget.reserveGrid(1, 32 << 20)
  expect(budget.snapshot().total).toBe(10 + (64 << 20) + 4 * 128 + (32 << 20))
  source.dispose(); await budget.reserveRaw(1, 10)
  expect(budget.snapshot().total).toBe(10 + (32 << 20))
})
it('propagates a changed verified source as Frozen and releases the model reservation', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const core = { call: async () => { throw new CoreCallError('Frozen', 'Changed on disk') } } as unknown as CoreClient
  await expect(prepareStructured(core, opened(), budget, new AbortController().signal)).rejects.toMatchObject({ code: 'Frozen' })
  expect(budget.snapshot().total).toBe(10)
})
const jsonl = { ...opened(), format: 'jsonl' } as Opened
const info = (parsed: number, done: boolean) => ({ ref: { session: 1, doc: 1, gen: 1, revision: 1 }, format: 'jsonl', status: done ? 'ready' : 'indexing', parsed, done, problems: [] })
it('Z95: a built JSONL source reads its counts again when the file grows, until done; a read the budget refuses waits, unlocked, for the next ask', async () => {
  vi.useFakeTimers()
  try {
    const answers: unknown[] = [info(2, true), info(3, false), info(4, true), new CoreCallError('Memory', 'the memory budget is full'), info(5, true)]
    const call = vi.fn(async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next })
    const source = await prepareStructured({ call } as unknown as CoreClient, jsonl, null, new AbortController().signal)
    const heard = vi.fn()
    source.subscribe!(heard)
    await vi.advanceTimersByTimeAsync(1000)
    expect(call).toHaveBeenCalledTimes(1) // built: nothing more to read
    source.grew!()
    await vi.advanceTimersByTimeAsync(1000)
    expect(call).toHaveBeenCalledTimes(3) // indexing, then done
    expect(source.info).toMatchObject({ parsed: 4, done: true })
    source.grew!()
    await vi.advanceTimersByTimeAsync(1000)
    expect(source.info).toMatchObject({ parsed: 4, status: 'ready', memory: true }) // the counts stay, and nothing is locked
    expect(call).toHaveBeenCalledTimes(4)
    source.grew!() // Retry
    await vi.advanceTimersByTimeAsync(1000)
    expect(source.info).toMatchObject({ parsed: 5, done: true })
    expect(source.info.memory).toBeUndefined()
    expect(heard).toHaveBeenCalledTimes(4)
    const tree = vi.fn(async () => ({ ...info(0, true), format: 'json' }))
    const json = await prepareStructured({ call: tree } as unknown as CoreClient, { ...opened(), format: 'json' } as Opened, null, new AbortController().signal)
    json.grew!()
    await vi.advanceTimersByTimeAsync(1000)
    expect(tree).toHaveBeenCalledOnce() // a Tree doesn't follow
  } finally { vi.useRealTimers() }
})
it('Z95: a growth heard while a read is out asks again once that read is answered', async () => {
  vi.useFakeTimers()
  try {
    let answer!: (value: unknown) => void
    const answers: unknown[] = [info(2, true), new Promise(resolve => { answer = resolve }), info(4, true)]
    const call = vi.fn(() => Promise.resolve(answers.shift()))
    const source = await prepareStructured({ call } as unknown as CoreClient, jsonl, null, new AbortController().signal)
    source.grew!()
    source.grew!() // while that read is out
    answer(info(3, true)) // answered as of before the growth
    await vi.advanceTimersByTimeAsync(1000)
    expect(call).toHaveBeenCalledTimes(3)
    expect(source.info).toMatchObject({ parsed: 4, done: true })
  } finally { vi.useRealTimers() }
})
const graph = (revision: number, ready: boolean, stale: boolean) => ({ adapter: 'claude-code-v1', mode: 'messages', confidence: 1, ready, messages: 3, events: 0,
  branches: 0, sidechains: 0, calls: 0, matchedResults: 0, unmatchedResults: 0, revision, stale })
it('Z95: a graph that observed records is finished again while Transcript shows, once its index is done and at most once a second; one not ready, at once; a refusal waits for the next read', async () => {
  vi.useFakeTimers()
  try {
    const builds: unknown[] = [{ ...info(3, true), transcript: graph(1, true, false) }]
    const finishes: unknown[] = []
    const call = vi.fn(async (method: string) => {
      const next = (method === 'structuredBuild' ? builds : finishes).shift()
      if (next instanceof Error) throw next
      return next
    })
    const asked = () => call.mock.calls.filter(([method]) => method === 'structuredTranscriptFinish').length
    const source = await prepareStructured({ call } as unknown as CoreClient, jsonl, null, new AbortController().signal)
    // Grown while another lens shows: the graph stays stale.
    builds.push({ ...info(3, false), transcript: graph(1, true, true) }, { ...info(4, true), transcript: graph(1, true, true) })
    source.grew!()
    await vi.advanceTimersByTimeAsync(2000)
    expect([source.info.done, asked()]).toEqual([true, 0])
    // Shown: at once, the first time.
    finishes.push({ ...info(4, true), transcript: graph(2, true, false) })
    source.showing!(true)
    await vi.advanceTimersByTimeAsync(0)
    expect([asked(), source.info.transcript?.revision]).toEqual([1, 2])
    // Grown again while it shows: a second after the last, not before; the index went on first (one read not done).
    builds.push({ ...info(5, false), transcript: graph(2, true, true) }, { ...info(5, true), transcript: graph(2, true, true) })
    finishes.push(new CoreCallError('Memory', 'the memory budget is full'))
    source.grew!()
    await vi.advanceTimersByTimeAsync(400)
    expect(asked()).toBe(1)
    await vi.advanceTimersByTimeAsync(700)
    expect([asked(), source.info.memory, source.info.transcript?.revision]).toEqual([2, true, 2]) // refused: as it was
    await vi.advanceTimersByTimeAsync(3000)
    expect(asked()).toBe(2) // nothing more until Retry reads again
    builds.push({ ...info(5, true), transcript: graph(2, true, true) })
    finishes.push({ ...info(5, true), transcript: graph(3, true, false) })
    source.grew!() // Retry
    await vi.advanceTimersByTimeAsync(1000)
    expect([asked(), source.info.memory, source.info.transcript?.revision]).toEqual([3, undefined, 3])
    // Recognised late, not ready: finished whatever shows.
    source.showing!(false)
    builds.push({ ...info(6, true), transcript: graph(3, false, true) })
    finishes.push({ ...info(6, true), transcript: graph(4, true, false) })
    source.grew!()
    await vi.advanceTimersByTimeAsync(1000)
    expect([asked(), source.info.transcript?.ready]).toEqual([4, true])
    source.dispose()
  } finally { vi.useRealTimers() }
})
it('terminates a YAML build that runs past its watchdog and locks the Tree with the reason', async () => {
  vi.useFakeTimers()
  try {
    const stuck: WorkerStub[] = []
    vi.stubGlobal('Worker', class extends WorkerStub { constructor() { super(); stuck.push(this) } postMessage() {} })
    const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
    const core = { call: async (method: string) => method === 'sourceBytes' ? new TextEncoder().encode('a: 1') : true } as unknown as CoreClient
    const pending = prepareStructured(core, opened(), budget, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(5000)
    const source = await pending
    expect(source.info).toMatchObject({ status: 'locked', reason: expect.stringContaining('longer than 5 s') })
    expect(stuck.map(worker => worker.stopped)).toEqual([true])
    expect(budget.snapshot().total).toBe(10)
  } finally { vi.useRealTimers() }
})
it('Z95: a rebuild reads the document as it is now, not the length at open, and is charged beside the Tree it replaces until the swap, then alone', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const calls: [string, Record<string, unknown>][] = []
  const core = { call: async (method: string, params: Record<string, unknown>) => { calls.push([method, params]); return method === 'sourceBytes' ? new Uint8Array(params.count as number).fill(97) : true } } as unknown as CoreClient
  const old = await prepareStructured(core, opened(), budget, new AbortController().signal)
  const held = (64 << 20) + 4 * 128, rebuilt = (64 << 20) + 100_000 * 128
  expect(budget.snapshot().total).toBe(10 + held)
  calls.length = 0
  // The new worker's build is held, so the rebuild is in flight with both workers alive.
  let build!: () => void
  const building = new Promise<void>(done => { build = done })
  vi.stubGlobal('Worker', class extends WorkerStub { postMessage(message: { id: number; method: string }) { void building.then(() => super.postMessage(message)) } })
  const pending = prepareStructured(core, opened(), budget, new AbortController().signal, 100_000)
  await vi.waitFor(() => expect(WorkerStub.created).toBe(2))
  expect(budget.snapshot().model, 'mid-rebuild: both workers are charged').toBe(held + rebuilt)
  build()
  const next = await pending
  expect(calls.filter(([m]) => m === 'sourceVerify').map(([, p]) => p.end)).toEqual([100_000, 100_000, 100_000])
  expect(calls.filter(([m]) => m === 'sourceBytes').map(([, p]) => [p.start, p.count])).toEqual([[0, 65536], [65536, 34464]])
  expect(budget.snapshot().model, 'built, before the swap: both still').toBe(held + rebuilt)
  old.dispose(); await budget.reserveGrid(1, 0)
  expect(budget.snapshot().model, 'the swap: the old one gives back its own').toBe(rebuilt)
  next.dispose(); await budget.reserveRaw(1, 10)
  expect(budget.snapshot().total, 'the new one is the live one: its disposal releases').toBe(10)
})
it('Z95: a rebuild that is refused or fails leaves the charge of the Tree still showing, and is refused unless both fit; a JSON one asks for a fresh revision, a first build does not', async () => {
  vi.stubGlobal('Worker', WorkerStub)
  let limit = Infinity
  const budget = new LensBudget({ call: async (_: string, params: { bytes: number }) => params.bytes <= limit }, 1, 1, 1, 10, 10)
  const core = { call: async (method: string) => method === 'sourceBytes' ? new TextEncoder().encode('a: 1') : true } as unknown as CoreClient
  const old = await prepareStructured(core, opened(), budget, new AbortController().signal)
  const held = budget.snapshot().total
  const refused = await prepareStructured(core, opened(), budget, new AbortController().signal, (8 << 20) + 1)
  expect(refused.info.status).toBe('locked')
  expect(budget.snapshot().total).toBe(held)
  // Room for the new model alone, not beside the one still showing: refused, as a first build the budget can't hold is.
  limit = held + (64 << 20) + 100 * 128 - 1
  const full = await prepareStructured(core, opened(), budget, new AbortController().signal, 100)
  expect(full.info).toMatchObject({ status: 'locked', reason: 'YAML Tree unavailable · memory budget is full' })
  expect(budget.snapshot().total).toBe(held)
  limit = Infinity
  const failing = { call: async () => { throw new CoreCallError('Frozen', 'Changed on disk') } } as unknown as CoreClient
  await expect(prepareStructured(failing, opened(), budget, new AbortController().signal, 100)).rejects.toMatchObject({ code: 'Frozen' })
  expect(budget.snapshot().total, 'a failed rebuild leaves the old one its charge').toBe(held)
  old.dispose()
  const json = vi.fn(async () => ({ ref: { session: 1, doc: 1, gen: 1, revision: 1 }, format: 'json', status: 'ready', done: true, problems: [] }))
  const jsonOpened = { ...opened(), format: 'json' } as Opened
  await prepareStructured({ call: json } as unknown as CoreClient, jsonOpened, null, new AbortController().signal)
  await prepareStructured({ call: json } as unknown as CoreClient, jsonOpened, null, new AbortController().signal, 50)
  expect(json.mock.calls.map(c => c.slice(0, 2))).toEqual([['structuredBuild', { view: jsonOpened.view }], ['structuredBuild', { view: jsonOpened.view, fresh: true }]])
})
