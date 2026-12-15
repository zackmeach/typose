// The test-hooks addon (plan m8) at the napi layer: its debug stats count what a document holds (plan C6), its
// per-read delay shows a cancelled read stopping within the chunk read it's in (plan C5), and its budget override shows
// the ledger refusing an open it can't hold (plan C1). Run by `npm run test:hooks`, after `npm run build:addon:hooks`;
// the release addon has none of this.
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it } from 'vitest'
import type * as Core from 'typose-node'
import type { Charges, DebugStats, Opened, ProgressEvent, StructuredInfo } from '../shared/protocol'
import { makeDispatcher } from './dispatch'

interface Hooks {
  debugStats(): Pick<DebugStats, 'jobs' | 'tasks' | 'handles' | 'delayMs' | 'ledger'>
  setReadDelay(ms: number): void
  setLimit(bytes: number): void
  docCharges(doc: Core.Doc): Charges
}
const core = createRequire(import.meta.url)('typose-node/hooks') as typeof Core & Hooks
/** The debug stats' counts of what's alive. */
const alive = () => (({ jobs, tasks, handles }) => ({ jobs, tasks, handles }))(core.debugStats())
const dir = mkdtempSync(join(tmpdir(), 'typose-hooks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => core.setReadDelay(0))
core.setBudget(totalmem()) // plan C1: as the core host does, before anything opens

const indexed = (doc: Core.Doc) =>
  new Promise<number>((ok, fail) => doc.startIndex(new core.Cancel(), (p) => (p.error ? fail(new Error(p.error)) : p.done && ok(p.lines))))
/** How a read ended: 'resolved', or its rejection's code. */
const ending = (read: Promise<unknown>) => read.then(
  () => 'resolved',
  (e: { code?: string }) => e.code
)

it('debug stats: a document holds a handle, its index a job, a read a task; once they end and it closes, none is left', async () => {
  const path = join(dir, 'stats.txt')
  writeFileSync(path, 'a\nb\n'.repeat(1000))
  expect(alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  const doc = core.Doc.open(path)
  expect(alive()).toEqual({ jobs: 0, tasks: 0, handles: 1 })
  const done = indexed(doc)
  if (!process.env.CI) expect(core.debugStats().jobs).toBe(1) // one sample: a hosted runner can end the index before it
  await done
  await expect.poll(() => core.debugStats().jobs).toBe(0) // its thread ends just after the last event
  const read = doc.page(1, 0, 10, new core.Cancel())
  expect(core.debugStats().tasks).toBe(1)
  await read
  await expect.poll(() => core.debugStats().tasks).toBe(0)
  doc.close()
  expect(alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
})

it.skipIf(process.platform !== 'win32')('local routes share one persistent root, survive source close, and release every handle/reservation', async () => {
  const sourcePath = join(dir, 'local-source.md')
  const childPath = join(dir, 'local-child.md')
  const textPath = join(dir, 'local-final.txt')
  writeFileSync(sourcePath, '# Source\n')
  writeFileSync(childPath, '# Child\n')
  writeFileSync(textPath, 'final\n')
  const baseline = core.debugStats()
  const source = core.Doc.open(sourcePath)
  let child: Core.Doc | undefined
  let text: Core.Doc | undefined
  try {
    expect(core.debugStats().handles).toBe(baseline.handles + 2) // source store + one held root
    await source.render(1, new core.Cancel())
    child = source.openLocal(1, 'local-child.md')
    expect(core.debugStats().handles).toBe(baseline.handles + 3) // root shared, one more store
    source.close()
    expect(core.debugStats().handles).toBe(baseline.handles + 2)
    await child.render(1, new core.Cancel())
    text = child.openLocal(1, 'local-final.txt')
    child.close()
    expect(core.debugStats().handles).toBe(baseline.handles + 2)
    text.reload()
    expect(text.localOnly).toBe(true)
    expect(core.debugStats().handles).toBe(baseline.handles + 2)
  } finally {
    text?.close()
    child?.close()
    source.close()
  }
  await expect.poll(() => core.debugStats().tasks).toBe(baseline.tasks)
  expect(core.debugStats().handles).toBe(baseline.handles)
  expect(core.debugStats().ledger.used).toBe(baseline.ledger.used)
})

it.skipIf(process.platform !== 'win32')('a refused local open/path reservation releases everything and leaves its source usable', async () => {
  const sourcePath = join(dir, 'local-budget.md')
  const targetPath = join(dir, 'local-budget.txt')
  writeFileSync(sourcePath, '# Source\n')
  writeFileSync(targetPath, 'target\n')
  const source = core.Doc.open(sourcePath)
  await source.render(1, new core.Cancel())
  await expect.poll(() => core.debugStats().tasks).toBe(0)
  const { used, limit } = core.debugStats().ledger
  const handles = core.debugStats().handles
  try {
    core.setLimit(used)
    expect(() => source.localPath(1, 'local-budget.txt')).toThrow(expect.objectContaining({ code: 'Memory' }))
    expect(() => source.openLocal(1, 'local-budget.txt')).toThrow(expect.objectContaining({ code: 'Memory' }))
    expect(core.debugStats().ledger.used).toBe(used)
    expect(core.debugStats().handles).toBe(handles)
  } finally {
    core.setLimit(limit)
  }
  try {
    const target = source.openLocal(1, 'local-budget.txt')
    expect(target.localOnly).toBe(true)
    target.close()
  } finally {
    source.close()
  }
})

it("plan C1: the ledger refuses an open it can't hold with Memory, and nothing stays charged; close returns it all", () => {
  // Four files of 4 MiB + 1 byte: each one's floor holds a 4-chunk cache (plus its hashes, checkpoints and metadata).
  const paths = [0, 1, 2, 3].map((i) => join(dir, `floor-${i}.txt`))
  for (const path of paths) writeFileSync(path, 'a line\n'.repeat(599_187).padEnd((4 << 20) + 1, 'x'))
  const { used: base, limit } = core.debugStats().ledger
  const probe = core.Doc.open(paths[0])
  const floor = core.docCharges(probe).total
  probe.close()
  expect(core.debugStats().ledger.used).toBe(base)
  expect(floor).toBeGreaterThan(4 << 20)
  const { openTemp } = core.limits()
  try {
    core.setLimit(base + 3 * floor + openTemp) // three documents' floors, and one open's temporaries on top
    const docs = paths.slice(0, 3).map((path) => core.Doc.open(path))
    expect(core.debugStats().ledger.used).toBe(base + 3 * floor)
    expect(() => core.Doc.open(paths[3])).toThrow(expect.objectContaining({ code: 'Memory' }))
    expect(core.debugStats().ledger.used).toBe(base + 3 * floor) // the refused open changed nothing
    for (const doc of docs) doc.close()
    expect(core.debugStats().ledger.used).toBe(base) // close returns every reservation (plan C6)
    const last = core.Doc.open(paths[3])
    expect(last.generation).toBe(1) // and the room is there again
    last.close() // not left for GC to release, which would move the ledger under the tests after this one
  } finally {
    core.setLimit(limit)
  }
})

// Plan (Rendered Markdown slice) §2.1: Markdown of many kinds of block, `blocks` times over.
const markdown = (blocks: number) =>
  Array.from({ length: blocks }, (_, i) => `# Heading ${i}\n\nSome *prose* with [a link](x.md) and \`code\`.\n\n- a\n- [ ] b\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<b>raw</b> <script>no</script>\n\n`).join('')

it('plan C1, C6: a Markdown build stays charged until close; a tight budget refuses it with Memory, charging nothing', async () => {
  const path = join(dir, 'build.md')
  writeFileSync(path, markdown(2_000))
  const { used: base, limit } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  try {
    const opened = core.debugStats().ledger.used
    try {
      core.setLimit(opened + (8 << 20)) // room for the read, not the parse
      expect(await ending(doc.render(1, new core.Cancel()))).toBe('Memory')
      expect(core.debugStats().ledger.used).toBe(opened)
    } finally {
      core.setLimit(limit)
    }
    const built = await doc.render(1, new core.Cancel())
    expect(built.blocks).toBe(10_000)
    const kept = core.debugStats().ledger.used - opened
    expect(kept).toBeGreaterThan(built.htmlBytes) // the items, as charged
    expect((await doc.render(1, new core.Cancel())).blocks).toBe(10_000)
    expect(core.debugStats().ledger.used - opened).toBe(kept) // a new build replaces the last
  } finally {
    doc.close()
  }
  expect(core.debugStats().ledger.used).toBe(base)
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
})

it('plan §2.1, C6: closing mid-build ends the build, in its read or its parse, and releases everything', async () => {
  const path = join(dir, 'cancel.md')
  writeFileSync(path, markdown(30_000)) // about 4 MiB
  const { used: base } = core.debugStats().ledger
  for (const delay of [100, 0]) {
    const doc = core.Doc.open(path)
    core.setReadDelay(delay) // 100 ms a chunk: the cancel lands in the read; without, in the parse
    const cancel = new core.Cancel()
    const built = ending(doc.render(1, cancel))
    await new Promise((ok) => setTimeout(ok, 150))
    const cancelled = performance.now()
    cancel.cancel() // the core host's close: cancel, then close
    doc.close()
    expect(await built).toBe('Cancelled')
    console.log(`a build cancelled after 150 ms (read delay ${delay} ms) ended ${(performance.now() - cancelled).toFixed(0)} ms later`)
    core.setReadDelay(0)
    await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
    expect(core.debugStats().ledger.used).toBe(base)
  }
})

it('the read delay takes only whole ms in [0, 10000] (plan C4)', () => {
  for (const ms of [NaN, Infinity, -1, 0.5, 10_001, 2 ** 32, 1e12])
    expect(() => core.setReadDelay(ms), String(ms)).toThrow(expect.objectContaining({ code: 'InvalidParams' }))
  for (const ms of [0, 10_000]) core.setReadDelay(ms)
})

it('plan C5: a cancelled read stops within the chunk read under way, and reads no other', async () => {
  const DELAY = 200
  // Six lines of 1 MiB + 100 bytes: each line of a page ends in the next chunk, so a page of four reads four new
  // chunks (the first one is read at open, before the delay is set).
  const path = join(dir, 'long.txt')
  writeFileSync(path, Array.from({ length: 6 }, (_, i) => String(i).repeat((1 << 20) + 100)).join('\n'))
  const read = async (cancelAfter?: number) => {
    const doc = core.Doc.open(path)
    await indexed(doc)
    core.setReadDelay(DELAY)
    const cancel = new core.Cancel()
    const start = performance.now()
    const ended = ending(doc.page(1, 0, 4, cancel))
    let cancelled = NaN
    if (cancelAfter !== undefined) {
      await new Promise((ok) => setTimeout(ok, cancelAfter))
      cancelled = performance.now()
      cancel.cancel()
    }
    const code = await ended
    const end = performance.now()
    const { delayMs } = core.debugStats() // this read's own slowest: setReadDelay, above and just below, starts it over
    core.setReadDelay(0)
    doc.close()
    return { code, total: end - start, afterCancel: end - cancelled, delayMs }
  }
  const whole = await read()
  expect(whole.code).toBe('resolved')
  expect(whole.total).toBeGreaterThanOrEqual(4 * DELAY - 20) // four chunk reads (Windows' timers run a little early)
  // The stats keep the slowest single delay: at least the one asked for, and less than the page's four.
  expect(whole.delayMs).toBeGreaterThanOrEqual(DELAY - 20)
  expect(whole.delayMs).toBeLessThan(whole.total)
  const cut = await read(1.5 * DELAY) // during the second
  console.log(`a page of four chunk reads: ${whole.total.toFixed(0)} ms; cancelled during the second, it ended ${cut.afterCancel.toFixed(0)} ms later (its slowest delay ${cut.delayMs.toFixed(0)} ms)`)
  expect(cut.code).toBe('Cancelled')
  // The rest of the read under way, and no other: under one of its delays, as long as its slowest took here, plus the
  // e2e test's 50 ms for the read, hash and resolve after the sleep. On the macOS runner four 200 ms delays took
  // 903-1086 ms, and in run 40072658390 this came 197 ms after the cancel (plan §7).
  expect(cut.afterCancel).toBeLessThan(cut.delayMs + 50)
})

// M5 PR 1: a Claude Code session of `pairs` questions, each answered with a tool call.
const session = (pairs: number) => Array.from({ length: pairs }, (_, i) =>
  JSON.stringify({ type: 'user', uuid: `u${i}`, parentUuid: i ? `a${i - 1}` : null, message: { role: 'user', content: `question ${i}` } }) + '\n' +
  JSON.stringify({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'read', input: { path: 'x' } }] } }) + '\n').join('')
const structuredDone = async (doc: Core.Doc) => {
  let info = await doc.structuredBuild(doc.generation, new core.Cancel())
  while (!info.done) info = await doc.structuredBuild(doc.generation, new core.Cancel())
  return info
}
/** A document's charges past Raw's own: its structured index's. */
const structuredBytes = (doc: Core.Doc) => (({ total, hashes, checkpoints, cache, metadata }) => total - hashes - checkpoints - cache - metadata)(core.docCharges(doc))

it('M5 PR 1: a transcript graph stays charged until close, at its structs\' size, and close releases it', async () => {
  const path = join(dir, 'transcript.jsonl'), plain = join(dir, 'transcript-generic.jsonl')
  writeFileSync(path, session(20_000))
  writeFileSync(plain, session(20_000).replaceAll('"type":', '"kind":')) // the same records, with no schema to detect
  const { used: base } = core.debugStats().ledger
  const docs = [core.Doc.open(path), core.Doc.open(plain)]
  try {
    const [info, generic] = [await structuredDone(docs[0]!), await structuredDone(docs[1]!)]
    expect(info.transcript).toMatchObject({ ready: true, messages: 40_000, calls: 20_000, matchedResults: 0 })
    expect(generic.transcript).toBeUndefined()
    const graph = structuredBytes(docs[0]!) - structuredBytes(docs[1]!)
    console.log(`a 40,000-record session's transcript graph: ${graph} bytes, ${(graph / 40_000).toFixed(0)} a record`)
    // At least each record's 200-byte entry (pinned in transcript.rs), and far below the parked graph's guess of 8 KB.
    expect(graph).toBeGreaterThan(40_000 * 200)
    expect(graph).toBeLessThan(40_000 * 1024)
  } finally {
    for (const doc of docs) doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it('M5 PR 1: closing a session mid-index ends its graph and releases it', async () => {
  const path = join(dir, 'transcript-close.jsonl')
  writeFileSync(path, session(50_000)) // about 12 MiB: 12 chunk reads
  const { used: base } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  core.setReadDelay(50)
  expect((await doc.structuredBuild(doc.generation, new core.Cancel())).done).toBe(false)
  await expect.poll(() => structuredBytes(doc), { timeout: 5_000 }).toBeGreaterThan(1 << 20) // the graph is growing
  expect((await doc.structuredBuild(doc.generation, new core.Cancel())).done).toBe(false)
  doc.close()
  core.setReadDelay(0)
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it('M5 PR 1: an index the budget stops releases its half-built graph, and Page says why', async () => {
  const path = join(dir, 'transcript-stopped.jsonl')
  // 40,000 messages the graph takes in, then a record of 3 million arrays the budget can't scan.
  const message = (i: number) => JSON.stringify({ type: i % 2 ? 'assistant' : 'user', uuid: `u${i}`, parentUuid: i ? `u${i - 1}` : null, message: { role: i % 2 ? 'assistant' : 'user', content: 'x' } })
  writeFileSync(path, Array.from({ length: 40_000 }, (_, i) => message(i) + '\n').join('') + `[${Array(3_000_000).fill('[]').join(',')}]\n`)
  const { used: base } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  try {
    await indexed(doc)
    const { used, limit } = core.debugStats().ledger
    try {
      core.setLimit(used + (52 << 20)) // the index's temporaries and the graph, not the scan
      await doc.structuredBuild(doc.generation, new core.Cancel())
      await expect.poll(() => core.debugStats().jobs, { timeout: 10_000 }).toBe(0) // the index thread stopped
    } finally {
      core.setLimit(limit)
    }
    const info = await doc.structuredBuild(doc.generation, new core.Cancel())
    const reason = 'Transcript graph stopped with the JSONL index; Rows remains available'
    console.log(`a stopped index: ${structuredBytes(doc)} bytes still charged to the structured index`)
    expect(info).toMatchObject({ done: false, reason: 'The memory budget stopped JSONL indexing', transcript: { ready: false, reason, messages: 0 } })
    expect(structuredBytes(doc)).toBeLessThan(1 << 20) // the JSONL index's own; the half-built graph held 17.6 MB
    expect(await doc.structuredTranscript(doc.generation, info.revision, info.transcript?.revision ?? 0, 0, 20, new core.Cancel()).catch((e: { code: string, message: string }) => [e.code, e.message])).toEqual(['Refused', `refused: ${reason}`])
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it('M5 PR 3: a ledger too tight to parse a call\'s arguments shows them as the string, and fails no Tools page', async () => {
  const path = join(dir, 'transcript-tight.jsonl')
  // Arguments of about 60 KiB, whose parse reserves 7 times that.
  const args = JSON.stringify({ text: 'x'.repeat(60_000) })
  const lines = [{ role: 'user', content: 'q' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: args } }] }, { role: 'tool', tool_call_id: 'c', content: 'r' }]
  writeFileSync(path, lines.map((line) => JSON.stringify(line) + '\n').join(''))
  const { used: base } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  try {
    await indexed(doc)
    let info = await doc.structuredBuild(doc.generation, new core.Cancel())
    while (!info.done) info = await doc.structuredBuild(doc.generation, new core.Cancel())
    const call = (await doc.structuredTranscript(doc.generation, info.revision, info.transcript?.revision ?? 0, 0, 20, new core.Cancel())).items[1]!
    const input = async () => (await doc.structuredTranscriptTools(doc.generation, info.revision, info.transcript!.revision, call.id, 0, 32, new core.Cancel())).tools[0]!.input
    const { used, limit } = core.debugStats().ledger
    try {
      core.setLimit(used + (16 << 20) + (64 << 10)) // the query's temporaries, not the parse
      expect(await input()).toMatchObject({ kind: 'string', more: true })
    } finally {
      core.setLimit(limit)
    }
    expect(await input()).toMatchObject({ kind: 'object', scope: expect.anything() })
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it("Z95: a refresh the budget can't hold is Memory, and the document stays as it was, unfrozen; with room, it grows", async () => {
  const path = join(dir, 'refresh-budget.txt')
  writeFileSync(path, 'a line\n'.repeat(1000))
  const { used: base, limit } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  try {
    await indexed(doc)
    appendFileSync(path, 'another line\n')
    const charges = core.docCharges(doc)
    try {
      core.setLimit(core.debugStats().ledger.used) // nothing free: the longer document's cache floor and hashes are refused
      expect(await ending(doc.refresh(1, new core.Cancel()))).toBe('Memory')
      expect([doc.size, core.docCharges(doc)]).toEqual([7000, charges])
    } finally {
      core.setLimit(limit)
    }
    expect(await doc.refresh(1, new core.Cancel())).toEqual({ start: 7000, end: 7013 }) // a frozen one is Frozen
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it("Z95: a run that continues the index, refused room for its checkpoints, says so and how far it got, with the document not frozen; with room, one goes on", async () => {
  const path = join(dir, 'refused-run.txt')
  writeFileSync(path, ('a'.repeat(1023) + '\n').repeat(1024)) // 1 MiB: a first run of one block
  const { used: base, limit } = core.debugStats().ledger
  const doc = core.Doc.open(path)
  const run = () => new Promise<Core.IndexProgress>((ok) => doc.startIndex(new core.Cancel(), (p) => (p.done || p.error) && ok(p)))
  try {
    expect(await run()).toMatchObject({ lines: 1024, done: true })
    appendFileSync(path, 'a tail\n')
    expect(await doc.refresh(1, new core.Cancel())).toEqual({ start: 1 << 20, end: (1 << 20) + 7 })
    let refused: Core.IndexProgress
    try {
      core.setLimit(core.debugStats().ledger.used) // the longer document's checkpoints don't fit
      refused = await run()
    } finally {
      core.setLimit(limit)
    }
    expect(refused).toMatchObject({ lines: 1024, bytes: 1 << 20, size: (1 << 20) + 7, done: false, memory: true, error: expect.stringContaining('memory budget') })
    expect((await doc.page(1, 0, 1, new core.Cancel())).items[0]!.text).toBe('a'.repeat(1023)) // not frozen
    expect(await run()).toMatchObject({ lines: 1025, bytes: (1 << 20) + 7, done: true })
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it('Z95, through the core host: a refresh continues the index to the new lines at the same generation; a close in the middle leaves 0 jobs, tasks and handles', async () => {
  const { used: base } = core.debugStats().ledger
  const events: ProgressEvent[] = []
  const dispatch = makeDispatcher({ coreVersion: core.coreVersion, limits: core.limits, reserveCache: core.reserveCache,
    cancelFlag: () => new core.Cancel(), openDoc: (path) => core.Doc.open(path) }, 11, (e) => events.push(e))
  let next = 1
  const value = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const response = await dispatch({ id: next++, method, params })
    if ('error' in response) throw Object.assign(new Error(response.error.message), response.error)
    return response.result as T
  }
  const open = async (name: string) => {
    const path = join(dir, name)
    writeFileSync(path, 'old line\n'.repeat(100))
    const opened = await value<Opened>('open', { path, count: 1, bytes: 0 })
    await expect.poll(() => events.some((e) => e.doc === opened.doc && e.done)).toBe(true)
    return { path, opened }
  }
  // The host starts the run that continues the index, whose events carry the new length.
  const { path, opened } = await open('refresh-host.txt')
  appendFileSync(path, 'new line\n'.repeat(50))
  expect(await value('refresh', { view: opened.view })).toEqual({ size: 1350 })
  await expect.poll(() => events.at(-1)).toMatchObject({ doc: opened.doc, gen: 1, lines: 150, size: 1350, done: true })
  const page = await value<{ items: { gen: number; text: string }[] }>('page', { doc: opened.doc, lens: 'raw', gen: 1, start: 99, count: 3 })
  expect(page.items.map((i) => [i.gen, i.text])).toEqual([[1, 'old line'], [1, 'new line'], [1, 'new line']])
  // A close just after a refresh, while that run starts or reads.
  appendFileSync(path, 'new line\n'.repeat(1 << 20))
  expect(await value('refresh', { view: opened.view })).toEqual({ size: 1350 + 9 * (1 << 20) })
  expect(await value('close', { doc: opened.doc })).toBe(true)
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  // A close while a refresh reads, each chunk read 200 ms late: it ends Cancelled.
  const second = await open('refresh-close.txt')
  appendFileSync(second.path, 'new line\n')
  core.setReadDelay(200)
  const refreshing = value('refresh', { view: second.opened.view }).catch((e: { code?: string }) => e.code)
  expect(await value('close', { doc: second.opened.doc })).toBe(true)
  expect(await refreshing).toBe('Cancelled')
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  core.reserveCache(0) // this dispatcher's share: its view and lease tables
  expect(core.debugStats().ledger.used).toBe(base)
})

it("Z95, through the core host: a JSONL index follows its file and takes back a half-written last line; a continuation the budget refuses keeps its counts, unfrozen, until a refresh asks again", async () => {
  const { used: base, limit } = core.debugStats().ledger
  const dispatch = makeDispatcher({ coreVersion: core.coreVersion, limits: core.limits, reserveCache: core.reserveCache,
    cancelFlag: () => new core.Cancel(), openDoc: (path) => core.Doc.open(path) }, 12, () => {})
  let next = 1
  const value = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const response = await dispatch({ id: next++, method, params })
    if ('error' in response) throw Object.assign(new Error(response.error.message), response.error)
    return response.result as T
  }
  const path = join(dir, 'follow.jsonl')
  writeFileSync(path, '{"a":1}\n{"b":2}\n')
  const opened = await value<Opened>('open', { path, count: 1, bytes: 0 })
  const info = () => value<StructuredInfo>('structuredBuild', { view: opened.view })
  const done = async () => {
    let last: StructuredInfo | undefined
    await expect.poll(async () => (last = await info()).done).toBe(true)
    return last!
  }
  const grow = async (bytes: string, retry?: true) => {
    appendFileSync(path, bytes)
    return value('refresh', { view: opened.view, ...(retry ? { retry } : {}) })
  }
  expect(await done()).toMatchObject({ rows: 2, parsed: 2, failed: 0, columns: 2 })
  expect(await grow('{"c":3}\n{"d":"half')).toEqual({ size: 34 })
  expect(await done()).toMatchObject({ rows: 4, parsed: 3, failed: 1, columns: 3, problems: [{ kind: 'parse', line: 4 }] })
  expect(await grow(' done"}\n')).toEqual({ size: 42 })
  expect(await done()).toMatchObject({ rows: 4, parsed: 4, failed: 0, blank: 0, columns: 4, problems: [] })
  await expect.poll(() => core.debugStats().jobs).toBe(0)
  try {
    core.setLimit(core.debugStats().ledger.used + (4 << 20)) // the extend and its line index, not the 16 MiB temporaries
    expect(await grow('{"e":5}\n')).toEqual({ size: 50 })
    await expect.poll(() => core.debugStats().jobs).toBe(0) // the continuation has ended, refused
  } finally {
    core.setLimit(limit)
  }
  expect(await info()).toMatchObject({ parsed: 4, done: false, memory: true })
  expect(await value('refresh', { view: opened.view })).toEqual({ size: 50 }) // neither grown nor asked: no new run
  expect(await info()).toMatchObject({ parsed: 4, done: false, memory: true })
  expect(await grow('', true)).toEqual({ size: 50 })
  const after = await done()
  expect(after).toMatchObject({ rows: 5, parsed: 5, columns: 5 })
  expect(after.memory).toBeUndefined()
  expect(await value('close', { doc: opened.doc })).toBe(true)
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  core.reserveCache(0) // this dispatcher's share: its view and lease tables
  expect(core.debugStats().ledger.used).toBe(base)
})

it("Z95, through the core host: a session's graph follows its file; a re-finish the budget refuses leaves the Transcript as it was, unfrozen, and the next one finishes it", async () => {
  const { used: base, limit } = core.debugStats().ledger
  const dispatch = makeDispatcher({ coreVersion: core.coreVersion, limits: core.limits, reserveCache: core.reserveCache,
    cancelFlag: () => new core.Cancel(), openDoc: (path) => core.Doc.open(path) }, 13, () => {})
  let next = 1
  const value = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const response = await dispatch({ id: next++, method, params })
    if ('error' in response) throw Object.assign(new Error(response.error.message), response.error)
    return response.result as T
  }
  const path = join(dir, 'follow-transcript.jsonl')
  writeFileSync(path, session(2000))
  const opened = await value<Opened>('open', { path, count: 1, bytes: 0 })
  try {
    const view = opened.view
    const done = async () => {
      let last: StructuredInfo | undefined
      await expect.poll(async () => (last = await value<StructuredInfo>('structuredBuild', { view })).done).toBe(true)
      return last!
    }
    const finish = () => value<StructuredInfo>('structuredTranscriptFinish', { view })
    expect((await done()).transcript).toMatchObject({ ready: true, stale: false, messages: 4000, calls: 2000, revision: 1 })
    // A question and a call: observed by the continuation, shown once the graph is finished again.
    appendFileSync(path, session(2001).slice(session(2000).length))
    await value('refresh', { view })
    const grown = await done()
    expect(grown.transcript).toMatchObject({ ready: true, stale: true, messages: 4000, revision: 1 })
    await expect.poll(() => core.debugStats().jobs).toBe(0) // the continuation has ended
    let refused: unknown
    try {
      core.setLimit(core.debugStats().ledger.used + (64 << 10)) // not the copy of 4,002 entries beside the graph shown
      refused = await finish().catch((e: { code?: string }) => e.code)
    } finally {
      core.setLimit(limit)
    }
    expect(refused).toBe('Memory')
    // As it was: its order still pages, and the document isn't frozen.
    expect((await done()).transcript).toMatchObject({ ready: true, stale: true, messages: 4000, revision: 1 })
    expect(await value('structuredTranscript', { ref: grown.ref, transcript: 1, start: 3999, count: 1 })).toMatchObject({ items: [{ record: 3999 }] })
    expect(await value('page', { doc: opened.doc, lens: 'raw', gen: 1, start: 0, count: 1 })).toMatchObject({ items: [{ gen: 1 }] })
    expect((await finish()).transcript).toMatchObject({ ready: true, stale: false, messages: 4002, calls: 2001, revision: 2 })
    expect(await value('structuredTranscript', { ref: grown.ref, transcript: 2, start: 4000, count: 2 })).toMatchObject({ items: [{ record: 4000 }, { record: 4001 }] })
  } finally {
    expect(await value('close', { doc: opened.doc })).toBe(true)
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  core.reserveCache(0) // this dispatcher's share: its view and lease tables
  expect(core.debugStats().ledger.used).toBe(base)
})

it("Z95: a continuation whose record the graph can't hold stops there with Memory, the Transcript as it was, and Retry goes on", async () => {
  const { used: base, limit } = core.debugStats().ledger
  const path = join(dir, 'graph-refused.jsonl')
  writeFileSync(path, session(2))
  const doc = core.Doc.open(path)
  try {
    expect((await structuredDone(doc)).transcript).toMatchObject({ ready: true, messages: 4, revision: 1 })
    await expect.poll(() => core.debugStats().jobs).toBe(0)
    // 1,024 calls of 4,000-byte ids: little to scan, 4 MiB of ids in the graph.
    const call = Buffer.from(`{"type":"tool_use","id":"${'x'.repeat(4000)}","name":"read","input":{}}`)
    const calls = Buffer.concat(Array.from({ length: 1024 }, (_, i) => i ? Buffer.concat([Buffer.from(','), call]) : call))
    appendFileSync(path, Buffer.concat([Buffer.from('{"type":"assistant","uuid":"big","parentUuid":"a1","message":{"role":"assistant","content":['), calls, Buffer.from(']}}\n')]))
    await doc.refresh(1, new core.Cancel())
    try {
      core.setLimit(core.debugStats().ledger.used + (17 << 20)) // its 16 MiB temporary and the record's scan, not the graph's 4 MiB of ids
      expect(doc.structuredContinue(doc.generation, false)).toBe(true)
      await expect.poll(() => core.debugStats().jobs).toBe(0)
    } finally {
      core.setLimit(limit)
    }
    const info = () => doc.structuredBuild(doc.generation, new core.Cancel())
    expect(await info()).toMatchObject({ rows: 4, done: false, memory: true, transcript: { ready: true, stale: false, messages: 4, revision: 1 } })
    expect(doc.structuredContinue(doc.generation, true)).toBe(true) // Retry
    await expect.poll(async () => (await info()).done).toBe(true)
    expect(await info()).toMatchObject({ rows: 5, transcript: { ready: true, stale: true, revision: 1 } })
    expect((await doc.structuredTranscriptFinish(doc.generation, new core.Cancel())).transcript).toMatchObject({ ready: true, messages: 5, calls: 1026, revision: 2 })
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

/** A JSONL document built, with `bytes` appended and taken in by an extend. */
const grownJsonl = async (name: string, bytes: string) => {
  const path = join(dir, name)
  writeFileSync(path, '{"a":1}\n')
  const doc = core.Doc.open(path)
  await structuredDone(doc)
  await expect.poll(() => core.debugStats().jobs).toBe(0)
  appendFileSync(path, bytes)
  await doc.refresh(1, new core.Cancel())
  return doc
}
const counts = ({ rows, parsed, failed, done, memory }: Core.StructuredInfo) => ({ rows, parsed, failed, done, memory })

it('Z95: a JSONL continuation is done only once its last record, still without its newline, is counted', async () => {
  const { used: base } = core.debugStats().ledger
  // 64 MiB of a last record: its scan is the window a `done` read before it was counted would show in.
  const doc = await grownJsonl('tail-done.jsonl', '{"b":2}\n{"big":"' + 'x'.repeat(64 << 20))
  try {
    expect(doc.structuredContinue(doc.generation, false)).toBe(true)
    let first = await doc.structuredBuild(doc.generation, new core.Cancel())
    while (!first.done) first = await doc.structuredBuild(doc.generation, new core.Cancel())
    expect(counts(first)).toEqual({ rows: 3, parsed: 2, failed: 1, done: true, memory: undefined }) // the first done answer
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
}, 60_000) // 64 MiB written and scanned: a hosted runner can need more than the 5 s default

it("Z95: a JSONL continuation the budget refuses at its last record isn't done, and Retry goes on", async () => {
  const { used: base, limit } = core.debugStats().ledger
  const doc = await grownJsonl('tail-refused.jsonl', '{"c":3}\n{"many":[' + Array(1_000_000).fill('{}').join(','))
  try {
    try {
      core.setLimit(core.debugStats().ledger.used + (17 << 20)) // its 16 MiB temporary and the record before, not the scan of a million objects
      expect(doc.structuredContinue(doc.generation, false)).toBe(true)
      await expect.poll(() => core.debugStats().jobs).toBe(0)
    } finally {
      core.setLimit(limit)
    }
    const info = () => doc.structuredBuild(doc.generation, new core.Cancel())
    expect(counts(await info())).toEqual({ rows: 2, parsed: 2, failed: 0, done: false, memory: true })
    expect(doc.structuredContinue(doc.generation, false)).toBe(false) // neither grown nor asked
    expect(doc.structuredContinue(doc.generation, true)).toBe(true) // Retry
    await expect.poll(async () => counts(await info())).toEqual({ rows: 3, parsed: 2, failed: 1, done: true, memory: undefined })
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
})

it('Z95: one JSONL continuation goes at a time: a start while one goes starts nothing', async () => {
  const { used: base } = core.debugStats().ledger
  const doc = await grownJsonl('continue-once.jsonl', '{"b":2}\n{"big":"' + 'x'.repeat(64 << 20))
  try {
    expect(doc.structuredContinue(doc.generation, false)).toBe(true)
    // Unguarded, each would start a run of its own, and each run, ending, would find the length not reached from
    // another's rescan of the last record, and go again.
    expect([doc.structuredContinue(doc.generation, false), doc.structuredContinue(doc.generation, true)]).toEqual([false, false])
    expect(core.debugStats().jobs).toBe(1)
    expect(counts(await structuredDone(doc))).toEqual({ rows: 3, parsed: 2, failed: 1, done: true, memory: undefined })
  } finally {
    doc.close()
  }
  await expect.poll(() => alive()).toEqual({ jobs: 0, tasks: 0, handles: 0 })
  expect(core.debugStats().ledger.used).toBe(base)
}, 60_000) // 64 MiB written and scanned: a hosted runner can need more than the 5 s default

// libuv's default pool has as many threads as there are page slots (`budget.rs`), so a fifth refresh would wait for a
// thread whether or not it takes a slot. A node process of its own gets a bigger pool: libuv reads the size when its
// pool starts.
it('Z95: a refresh takes a page slot: with more pool threads than slots, a fifth waits while four refreshes hold them', () => {
  const script = [
    'const [, addon, dir] = process.argv',
    "const core = require(addon), fs = require('node:fs'), path = require('node:path')",
    "core.setBudget(require('node:os').totalmem())",
    'const docs = [0, 1, 2, 3, 4].map((i) => {',
    "  const p = path.join(dir, 'slot-' + i + '.txt')",
    "  fs.writeFileSync(p, 'x\\n'.repeat(100))",
    '  return { p, doc: core.Doc.open(p) }',
    '})',
    "for (const { p } of docs.slice(0, 4)) fs.appendFileSync(p, 'y\\n')",
    'core.setReadDelay(500) // each of the four holds its slot through a chunk read',
    'const order = []',
    "const held = docs.slice(0, 4).map(({ doc }) => doc.refresh(1, new core.Cancel()).then(() => order.push('held')))",
    'setTimeout(() => {',
    "  const fifth = docs[4].doc.refresh(1, new core.Cancel()).then(() => order.push('fifth')) // nothing to read",
    '  Promise.all([...held, fifth]).then(() => {',
    '    core.setReadDelay(0)',
    '    for (const { doc } of docs) doc.close()',
    '    console.log(JSON.stringify(order))',
    '  })',
    '}, 100)'
  ].join('\n')
  const addon = createRequire(import.meta.url).resolve('typose-node/hooks')
  const child = spawnSync(process.execPath, ['-e', script, addon, dir], {
    env: { ...process.env, UV_THREADPOOL_SIZE: '8' }, encoding: 'utf8', timeout: 30_000
  })
  expect(child.status, child.stderr).toBe(0)
  const order = JSON.parse(child.stdout) as string[]
  expect(order).toHaveLength(5)
  expect(order.indexOf('fifth'), child.stdout).toBeGreaterThan(0) // after at least one of the four
}, 60_000) // above the child's own 30 s: vitest fails a synchronous test that overran its default 5 s even when it passed

// A CSV configure and a structured build wait for an index slot on a thread of their own, not on one of libuv's pool
// threads, and a CSV configure gives its page slot back while it waits. With libuv's default pool of 4 (the child's),
// four of them waiting behind two long JSONL builds would otherwise hold every pool thread, or every page slot, and a
// page read on another document would wait until a build ended.
it('a page read runs while four CSV configures or four JSONL builds wait for an index slot', () => {
  const at = join(dir, 'index-wait')
  mkdirSync(at)
  writeFileSync(join(at, 'small.txt'), Array.from({ length: 1000 }, (_, i) => `line ${i}\n`).join(''))
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(at, `w${i}.csv`), 'a,b,c\n' + Array.from({ length: 1000 }, (_, r) => `${r},${r * 2},x\n`).join(''))
    writeFileSync(join(at, `w${i}.jsonl`), Array.from({ length: 200 }, (_, r) => `{"r":${r}}\n`).join(''))
  }
  // 16 MiB each: 16 chunk reads at the 200 ms read delay hold an index slot for about 3 s.
  for (const n of ['h0', 'h1']) writeFileSync(join(at, `${n}.jsonl`), (JSON.stringify({ pad: 'p'.repeat(1000) }) + '\n').repeat(16_600))
  const script = `
const [, addon, dir] = process.argv
const core = require(addon), path = require('node:path')
const P = (n) => path.join(dir, n), now = () => performance.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = () => (({ jobs, tasks, handles }) => ({ jobs, tasks, handles }))(core.debugStats())
const quiet = async () => {
  for (const t = now(); now() - t < 20000; ) {
    const a = alive()
    if (!a.jobs && !a.tasks && !a.handles) return true
    await sleep(5)
  }
  return false
}
const indexed = (doc) => new Promise((ok, fail) => doc.startIndex(new core.Cancel(), (p) => (p.error ? fail(new Error(p.error)) : p.done && ok())))
;(async () => {
  core.setBudget(require('node:os').totalmem())
  const warm = core.Doc.open(P('small.txt')) // the first slot reserves the pool for the process's life
  await indexed(warm)
  warm.close()
  await quiet()
  const base = core.debugStats().ledger.used, out = {}
  for (const kind of ['csv', 'jsonl']) {
    const cancels = [], C = () => cancels[cancels.push(new core.Cancel()) - 1]
    const small = core.Doc.open(P('small.txt'))
    await indexed(small)
    const waiters = [0, 1, 2, 3].map((i) => core.Doc.open(P('w' + i + '.' + kind)))
    const holders = ['h0.jsonl', 'h1.jsonl'].map((n) => core.Doc.open(P(n)))
    core.setReadDelay(200)
    const t0 = now()
    await Promise.all(holders.map((d) => d.structuredBuild(d.generation, C()))) // each resolves once its job holds a slot
    const waiting = Promise.allSettled(waiters.map((d) =>
      kind === 'csv' ? d.csvConfigure(d.generation, ',', 1, C()) : d.structuredBuild(d.generation, C())))
    await sleep(300)
    const t1 = now()
    await small.page(small.generation, 0, 10, C())
    const read = Math.round(now() - t1)
    const settled = (await waiting).map((s) => s.status)
    const waited = Math.round(now() - t0)
    core.setReadDelay(0)
    for (const c of cancels) c.cancel()
    for (const d of [small, ...waiters, ...holders]) d.close()
    out[kind] = { read, waited, settled, quiet: await quiet(), ledger: core.debugStats().ledger.used - base }
  }
  console.log(JSON.stringify(out))
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
`
  const addon = createRequire(import.meta.url).resolve('typose-node/hooks')
  const env = { ...process.env }
  delete env.UV_THREADPOOL_SIZE // libuv's default pool: 4 threads
  const child = spawnSync(process.execPath, ['-e', script, addon, at], { env, encoding: 'utf8', timeout: 60_000 })
  expect(child.status, child.stderr).toBe(0)
  type Run = { read: number; waited: number; settled: string[]; quiet: boolean; ledger: number }
  const out = JSON.parse(child.stdout) as Record<'csv' | 'jsonl', Run>
  for (const run of [out.csv, out.jsonl]) {
    expect(run.settled, child.stdout).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'])
    expect(run.waited, child.stdout).toBeGreaterThan(2000) // the waiters waited behind the holders, the read among them
    expect(run.read, child.stdout).toBeLessThan(1000)
    expect(run.quiet, child.stdout).toBe(true)
    expect(run.ledger, child.stdout).toBe(0)
  }
}, 90_000) // above the child's own 60 s
