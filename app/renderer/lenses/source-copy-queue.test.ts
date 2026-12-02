import { expect, it } from 'vitest'
import { SourceCopyQueue } from './source-copy-queue'
import { copySourceSpan } from './source-copy'

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
/** Every promise chain that can move has moved. */
const settle = () => new Promise<void>(done => setTimeout(done))
it('changing selection during a delayed source read retains the existing clipboard', async () => {
  const gate = deferred(), started = deferred(), queue = new SourceCopyQueue(() => {})
  let clipboard = 'prior clipboard', released = 0
  const copied = queue.run('first', (current, signal) => copySourceSpan({ valid: current, reserve: async () => true,
    read: async () => { started.resolve(); await gate.promise; return new TextEncoder().encode('new') },
    verify: async () => true, confirm: async () => true, write: async text => { clipboard = text; return true }, cancelWrite() {}
  }, 0, 3, 'utf-8', signal), async () => { released++ })
  await started.promise; queue.cancel(); gate.resolve()
  expect(await copied).toBe(false); expect(clipboard).toBe('prior clipboard'); expect(released).toBe(1)
})
it('settles an old reservation release before a newer copy can reserve', async () => {
  const read = deferred(), started = deferred(), order: string[] = [], queue = new SourceCopyQueue(() => {})
  const first = queue.run('old', async current => { order.push('old reserve'); started.resolve(); await read.promise; return current() }, async () => { order.push('old release') })
  await started.promise
  const second = queue.run('new', async current => { order.push('new reserve'); return current() }, async () => { order.push('new release') })
  read.resolve(); expect(await first).toBe(false); expect(await second).toBe(true)
  expect(order).toEqual(['old reserve', 'old release', 'new reserve', 'new release'])
})
it('a held job keeps its place through cancel() and a later run, a selection copy is still cancelled, and none overlap', async () => {
  const gate = deferred(), started = deferred(), order: string[] = [], queue = new SourceCopyQueue(() => {})
  let holding = 0, most = 0
  const enter = (name: string) => { order.push(name); most = Math.max(most, ++holding) }
  const leave = async () => { holding-- }
  const running = queue.run('copy', async current => { enter('copy'); started.resolve(); await gate.promise; return current() }, leave)
  await started.promise
  const held = queue.hold(async () => { enter('held'); await Promise.resolve(); return 'saved' }, leave)
  const waiting = queue.run('waiting', async () => { enter('waiting'); return true }, leave) // cancels the running copy
  queue.cancel() // drops the waiting copy, not the held job
  const later = queue.run('later', async current => { enter('later'); return current() }, leave)
  gate.resolve()
  expect([await running, await held, await waiting, await later]).toEqual([false, 'saved', false, true])
  expect(order).toEqual(['copy', 'held', 'later'])
  expect([most, holding]).toEqual([1, 0])
})
it('a held job that throws still releases, and the next starts only once that release has settled', async () => {
  const refused = deferred(), releasing = deferred(), order: string[] = [], queue = new SourceCopyQueue(() => {})
  const failed = queue.hold(async () => { order.push('a'); await refused.promise; throw new Error('the memory budget is full') },
    async () => { await releasing.promise; order.push('a released') })
  const next = queue.hold(async () => { order.push('b'); return 'b' }, async () => { order.push('b released') })
  refused.resolve(); await settle()
  expect(order).toEqual(['a'])
  releasing.resolve()
  await expect(failed).rejects.toThrow('the memory budget is full')
  expect(await next).toBe('b')
  expect(order).toEqual(['a', 'a released', 'b', 'b released'])
})
it('a held job cancels no copy: the one running before it still writes', async () => {
  const gate = deferred(), started = deferred(), cancelled: string[] = [], queue = new SourceCopyQueue(token => cancelled.push(token))
  const copy = queue.run('copy', async current => { started.resolve(); await gate.promise; return current() }, async () => {})
  await started.promise
  const held = queue.hold(async () => 'held', async () => {})
  expect(cancelled).toEqual([])
  gate.resolve()
  expect([await copy, await held]).toEqual([true, 'held'])
})
it('a copy dropped while it waits says so in the cancel that drops it; one already running does not', async () => {
  const drawing = deferred(), said: string[] = [], queue = new SourceCopyQueue(() => {})
  let ran = false
  const held = queue.hold(async () => { await drawing.promise }, async () => {})
  const scrolled = queue.run('scrolled', async () => { ran = true; return true }, async () => {}, () => said.push('scrolled'))
  queue.cancel() // a scroll
  expect(said).toEqual(['scrolled'])
  const replaced = queue.run('replaced', async () => { ran = true; return true }, async () => {}, () => said.push('replaced'))
  const later = queue.run('later', async current => current(), async () => {}, () => said.push('later'))
  expect(said).toEqual(['scrolled', 'replaced'])
  drawing.resolve(); await held
  expect([await scrolled, await replaced, await later, ran]).toEqual([false, false, true, false])
  const started = deferred(), gate = deferred()
  const running = queue.run('running', async current => { started.resolve(); await gate.promise; return current() }, async () => {}, () => said.push('running'))
  await started.promise; queue.cancel(); gate.resolve()
  expect(await running).toBe(false)
  expect(said).toEqual(['scrolled', 'replaced'])
})
it('a print holds its turn from its build to its release: it waits for a drawing, and nothing runs beside it', async () => {
  const drawing = deferred(), order: string[] = [], queue = new SourceCopyQueue(() => {})
  let holding = 0, most = 0
  const enter = (name: string) => { order.push(name); most = Math.max(most, ++holding) }
  const leave = (name: string) => async () => { order.push(`${name} released`); holding-- }
  const save = queue.hold(async () => { enter('save'); await drawing.promise }, leave('save'))
  const print = queue.holdUntilReleased(async () => { enter('print'); return { pages: 1, release: async () => { await settle(); await leave('print')() } } })
  const copy = queue.run('copy', async current => { enter('copy'); return current() }, leave('copy'))
  const image = queue.hold(async () => { enter('image') }, leave('image'))
  queue.cancel() // a scroll drops the waiting copy, not the print
  await settle()
  expect(order).toEqual(['save'])
  drawing.resolve()
  const payload = await print
  await settle()
  expect([payload.pages, order]).toEqual([1, ['save', 'save released', 'print']])
  await payload.release()
  expect(order).toEqual(['save', 'save released', 'print', 'print released'])
  await Promise.all([save, copy, image])
  expect(order).toEqual(['save', 'save released', 'print', 'print released', 'image', 'image released'])
  expect([await copy, most, holding]).toEqual([false, 1, 0])
})
it('a print that fails to build ends its turn with its error, and the next job runs', async () => {
  const queue = new SourceCopyQueue(() => {})
  const print = queue.holdUntilReleased<{ release(): Promise<void> }>(async () => { throw new Error('Print is unavailable · the memory budget is full') })
  const next = queue.hold(async () => 'next', async () => {})
  await expect(print).rejects.toThrow('Print is unavailable · the memory budget is full')
  expect(await next).toBe('next')
})
it('a print whose release rejects still ends its turn, and the next job runs', async () => {
  const queue = new SourceCopyQueue(() => {})
  const print = await queue.holdUntilReleased(async () => ({ release: async () => { throw new Error('release failed') } }))
  const next = queue.hold(async () => 'next', async () => {})
  await expect(print.release()).rejects.toThrow('release failed')
  expect(await next).toBe('next')
})
it('cancels an old clipboard token immediately while confirmation is pending', async () => {
  const confirmation = deferred(), started = deferred(), cancelled: string[] = []
  const queue = new SourceCopyQueue(token => cancelled.push(token)); let copied = false
  const job = queue.run('old', async current => { started.resolve(); await confirmation.promise; if (current()) copied = true; return current() }, async () => {})
  await started.promise; queue.cancel()
  expect(cancelled).toContain('old')
  confirmation.resolve(); expect(await job).toBe(false); expect(copied).toBe(false)
})
