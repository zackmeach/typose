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
  abort.abort()
  await expect(pending).rejects.toThrow('Cancelled')
  expect(WorkerStub.created).toBe(0); expect(budget.snapshot().total).toBe(10)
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
