// Brief §7.9 and §8.2: what each file state shows. The e2e tests render the states a fixture can trigger; this
// covers them all, the slow open and the memory refusal (plan §7 proposal 1, triggered from PR 6) included.
import { expect, it } from 'vitest'
import type { Opened } from '../shared/protocol'
import { type Card, RENDERED_OFF, infoLine, jsonlCounts, parentName, view } from './card'

const PATH = 'C:\\logs\\run.jsonl'
const opened = (over: Partial<Opened> = {}): Opened => ({
  doc: 1,
  gen: 1,
  format: 'text',
  size: 1000,
  encoding: 'UTF-8',
  lines: 0,
  indexed: false,
  blank: false,
  firstPage: { items: [] },
  reserved: 0,
  ...over
})
const open = (over: Partial<Extract<Card, { kind: 'open' }>> = {}): Extract<Card, { kind: 'open' }> => ({
  kind: 'open',
  path: PATH,
  opened: opened(),
  lines: 1_234_567,
  bytes: 250,
  indexed: false,
  ...over
})
const failed = (code: Extract<Card, { kind: 'failed' }>['code'], message = ''): Card => ({ kind: 'failed', path: PATH, code, message })

it('keeps the immediate breadcrumb parent across Windows, POSIX and root-level paths', () => {
  for (const [path, parent] of [
    ['C:\\work\\pulse\\launch-plan.md', 'pulse'], ['/work/pulse/launch-plan.md', 'pulse'],
    ['C:\\launch-plan.md', 'C:'], ['/launch-plan.md', '/'], ['launch-plan.md', ''],
    ['C:\\a long parent\\a long filename.md', 'a long parent']
  ]) expect(parentName(path), path).toBe(parent)
})

it('shows each file state', () => {
  const rows: [state: string, card: Card, want: Partial<ReturnType<typeof view>>][] = [
    ['no file', { kind: 'empty' }, { body: { message: '', actions: ['Open file…'] } }],
    ['opening, before 300 ms', { kind: 'opening', path: PATH, slow: false }, { status: '', progress: null, body: { message: '', actions: [] } }],
    ['slow open', { kind: 'opening', path: PATH, slow: true }, { status: 'Opening…', progress: 'indeterminate', body: { message: '', actions: ['Close'] } }],
    ['indexing', open(), { status: 'Indexing 1.2M lines…', lines: undefined, progress: 0.25, banner: null, body: { raw: true } }],
    // Brief §7.6: at rest the header says nothing; the count and encoding are in File info.
    ['indexed', open({ indexed: true }), { status: '', lines: 1_234_567, progress: null, banner: null }],
    ['one line, indexing', open({ lines: 1 }), { status: 'Indexing 1 line…' }],
    ['empty file', open({ opened: opened({ size: 0, blank: true }), lines: 0, indexed: true }), { body: { message: 'Empty file', actions: [] } }],
    ['changed on disk', open({ indexed: true, frozen: 'changed on disk' }), { banner: { text: 'Changed on disk', action: 'Reload (Ctrl+R)' }, body: { raw: true } }],
    // Plan C1: a Reload the ledger refused keeps Raw at its generation (Z34), even a frozen one's.
    [
      'reload refused',
      open({ indexed: true, frozen: 'changed on disk', refused: true }),
      { banner: { text: "Can't reload: Typose's memory budget is full", action: 'Retry (Ctrl+R)' }, body: { raw: true } }
    ],
    ['changed on disk mid-index', open({ frozen: 'changed on disk (chunk 3)' }), { status: 'Indexing stopped at 1,234,567 lines', progress: null }],
    ['binary', failed('Binary', 'binary file'), { body: { message: 'Binary file · not shown', detail: 'It has a .jsonl name but contains NUL bytes in the first 8 KB.', actions: ['Open with default app', 'Show in folder'] } }],
    ['binary, not a text name', { kind: 'failed', path: 'C:\\x\\archive.zip', code: 'Binary', message: '' }, { body: { message: 'Binary file · not shown', detail: 'It contains NUL bytes in the first 8 KB.', actions: ['Open with default app', 'Show in folder'] } }],
    ['missing', failed('NotFound', 'io: not found'), { body: { message: `File not found at ${PATH}`, actions: ['Locate…', 'Close'] } }],
    [
      'permission denied',
      failed('PermissionDenied', 'io: access is denied'),
      { body: { message: `Can't read ${PATH} · permission denied`, actions: ['Retry', 'Close'] } }
    ],
    [
      'memory refused',
      failed('Memory', 'over budget'),
      { body: { message: "Can't open run.jsonl · Typose's memory budget is full. Close a file, then Retry.", actions: ['Retry', 'Close'] } }
    ],
    ['any other failure', failed('Refused', 'refused: a device path'), { body: { message: `Can't open ${PATH} · refused: a device path`, actions: ['Close'] } }],
    // Plan C7: Reopen once a new core is up; until then (60 s after a second death) the stopped state.
    ['core stopped', { kind: 'gone', path: PATH, line: 40, ready: false }, { body: { message: "Typose's core stopped", actions: [] } }],
    ['core stopped, a new one up', { kind: 'gone', path: PATH, line: 40, ready: true }, { body: { message: "Typose's core stopped", actions: ['Reopen'] } }],
    ['core stopped with no file, a new one up', { kind: 'gone', ready: true }, { body: { message: "Typose's core stopped", actions: ['Open file…'] } }]
  ]
  for (const [state, card, want] of rows) expect(view(card), state).toMatchObject(want)
})

it('Z95: a run that continues the index after an append keeps the settled status; the budget refusing the growth says so', () => {
  // Indexed once, then an append: the continuation sends done: false. No "Indexing…", and no bar past its end.
  const continuing = open({ lines: 1_234_570, bytes: 1500, size: 2000, indexed: false, indexedOnce: true })
  expect(view(continuing)).toMatchObject({ status: '', lines: 1_234_570, progress: null, banner: null })
  // A first index's bar is a share of the live size, never past 1.
  expect(view(open({ bytes: 500, size: 2000 })).progress).toBe(0.25)
  expect(view(open({ indexed: true, cantFollow: true }))).toMatchObject({ status: '',
    banner: { text: "Can't follow · memory budget is full", action: 'Retry' }, body: { raw: true } })
  // Every lens says it: Grid, Tree and Rendered are asked about their file too, and Retry asks for them, or they would
  // never hear of a growth again.
  for (const [lens, format] of [['rendered', 'markdown'], ['grid', 'csv'], ['tree', 'json'], ['rows', 'jsonl'], ['table', 'jsonl'], ['transcript', 'jsonl']] as const)
    expect(view(open({ opened: opened({ format }), indexed: true, cantFollow: true, lens })).banner?.action, lens).toBe('Retry')
  // A freeze is the stronger news.
  expect(view(open({ indexed: true, cantFollow: true, frozen: 'changed on disk' })).banner).toEqual({ text: 'Changed on disk', action: 'Reload (Ctrl+R)' })
  // A JSONL card stays settled while Raw's index continues.
  const info = { ref: { session: 1, doc: 1, gen: 1, revision: 1 }, format: 'jsonl' as const, status: 'ready' as const, parsed: 3, failed: 0, blank: 0, done: true, problems: [] }
  expect(view(open({ opened: opened({ format: 'jsonl' }), lines: 4, indexedOnce: true, structured: info })).status).toBe('')
})

it('Z95: Grid, Tree and Rendered say the file grew once it is longer than they were built from, below the freeze, never over a lens that follows', () => {
  const grew = { text: 'File grew', action: 'Refresh' }
  const md = (over: Partial<Extract<Card, { kind: 'open' }>>) => open({ opened: opened({ format: 'markdown', size: 100 }), indexed: true, ...over })
  for (const [lens, format] of [['rendered', 'markdown'], ['grid', 'csv'], ['tree', 'json']] as const) {
    const card = open({ opened: opened({ format, size: 100 }), indexed: true, lens })
    expect(view(card).banner, lens + ', not grown').toBeNull()
    expect(view({ ...card, size: 100 }).banner, lens + ', the same length').toBeNull()
    expect(view({ ...card, size: 101 }).banner, lens).toEqual(grew)
    expect(view({ ...card, size: 101, builtAt: 101 }).banner, lens + ', built from that length').toBeNull()
    expect(view({ ...card, size: 150, builtAt: 101 }).banner, lens + ', grown again').toEqual(grew)
    expect(view({ ...card, size: 101, cantFollow: true }).banner, lens + ', grown, then a growth refused: Refresh shows what was had').toEqual(grew)
    expect(view({ ...card, size: 101, frozen: 'changed on disk' }).banner, lens + ', the freeze wins').toEqual({ text: 'Changed on disk', action: 'Reload (Ctrl+R)' })
    expect(view({ ...card, size: 101, refused: true }).banner?.text, lens + ', so does a refused reload').toBe("Can't reload: Typose's memory budget is full")
  }
  // A lens that follows never says it: Raw, and the others the file's format has.
  expect(view(md({ lens: 'raw', size: 150 })).banner).toBeNull()
  for (const lens of ['rows', 'table', 'transcript'] as const) expect(view(open({ opened: opened({ format: 'jsonl', size: 100 }), indexed: true, lens, size: 150 })).banner, lens).toBeNull()
  // Rendered and Raw of the same card: the banner follows what is showing.
  expect(view(md({ lens: 'rendered', size: 150 })).banner).toEqual(grew)
})

it('counts every JSONL source line once, blank and failed lines included', () => {
  const info = (done: boolean) => ({ ref: { session: 1, doc: 1, gen: 1, revision: 1 }, format: 'jsonl' as const, status: 'ready' as const, rows: 13, parsed: 11, failed: 2, blank: 1, done, problems: [] })
  const jsonl = open({ opened: opened({ format: 'jsonl' }), lines: 14, indexed: true, structured: info(true) })
  // At rest the counts are in File info; the header shows them while the JSONL index runs.
  expect(view(jsonl)).toMatchObject({ status: '', lines: 14 })
  expect(jsonlCounts(info(true), 14)).toBe('14 lines · 11 parsed · 2 failed · 1 blank')
  expect(view({ ...jsonl, structured: info(false) })).toMatchObject({ status: '14 lines · 11 parsed · 2 failed · 1 blank…', lines: undefined })
  expect(view({ ...jsonl, structured: { ...info(false), parsed: 0, failed: 0, blank: 0 } }).status).toBe('14 lines · 0 parsed · 0 failed · 0 blank…')
  const stopped = { ...info(false), status: 'partial' as const, reason: 'The memory budget stopped JSONL indexing' }
  expect(view({ ...jsonl, structured: stopped }).status).toBe('14 lines · 11 parsed · 2 failed · 1 blank · The memory budget stopped JSONL indexing · Reload (Ctrl+R)')
  expect(view({ ...jsonl, indexed: false }).status).toBe('Indexing 14 lines…')
})

it('counts CSV rows in the header only while they grow; File info gives every format its size, encoding and lines', () => {
  const csv = (done: boolean) => ({ ref: { session: 1, doc: 1, gen: 1, revision: 1 }, status: 'ready' as const, delimiter: ',' as const, header: true,
    encoding: 'UTF-8', sourceRecords: 1_235, done, expectedColumns: 3, maxColumnsKnown: 3, metadataDone: done })
  const card = open({ opened: opened({ format: 'csv' }), indexed: true, csv: csv(false) })
  expect(view(card)).toMatchObject({ status: '1,234 rows…', lines: undefined })
  expect(view({ ...card, csv: csv(true) })).toMatchObject({ status: '', lines: 1_234_567 })
  expect(infoLine(open({ size: 2_000 }))).toBe('2,000 bytes · UTF-8 · 1,234,567 lines')
  expect(infoLine(open({ lines: 1 }))).toBe('1,000 bytes · UTF-8 · 1 line')
})

it('gives Markdown its switch, and the reasons Rendered stays off', () => {
  const md = open({ opened: opened({ format: 'markdown' }), indexed: true, lens: 'raw' })
  expect(view(md).lenses).toEqual({ showing: 'raw', renderedOff: undefined })
  expect(view({ ...md, lens: 'rendered' }).body).toEqual({ rendered: true })
  expect(view({ ...md, rendering: true })).toMatchObject({ status: 'Rendering…', lines: undefined })
  expect(view({ ...md, renderedOff: 'ceiling' }).lenses).toEqual({ showing: 'raw', renderedOff: RENDERED_OFF.ceiling })
  expect(view({ ...md, renderedOff: 'memory' }).lenses).toEqual({ showing: 'raw', renderedOff: RENDERED_OFF.memory })
  expect(view(open({ indexed: true })).lenses).toBeNull()
  const empty = open({ opened: opened({ format: 'markdown', blank: true, size: 0 }), lines: 0, indexed: true })
  expect(view(empty)).toMatchObject({ body: { message: 'Empty file', actions: [] }, lenses: null })
})

it('requires manual selection after a local capability is lost', () => {
  expect(view({ kind: 'gone', path: PATH, ready: true, localOnly: true }).body).toEqual({
    message: "Typose's core stopped · Open the file again to continue", actions: ['Open file…']
  })
  for (const code of ['Memory', 'PermissionDenied', 'NotFound', 'Refused'] as const) {
    expect(view({ kind: 'failed', path: PATH, code, message: 'route unavailable', localOnly: true }).body).toEqual({
      message: `Can't open ${PATH} · route unavailable`, actions: ['Locate…', 'Close']
    })
  }
})

it('offers Reload for an owned inactive snapshot without granting path-based local recovery', () => {
  expect(view({ kind: 'failed', path: PATH, code: 'Frozen', message: 'changed on disk', localOnly: true, reloadable: true }).body).toEqual({
    message: "Can't open " + PATH + ' · changed on disk', actions: ['Reload', 'Close']
  })
  expect(view({ kind: 'failed', path: PATH, code: 'Frozen', message: 'route unavailable', localOnly: true }).body).toEqual({
    message: "Can't open " + PATH + ' · route unavailable', actions: ['Locate…', 'Close']
  })
})
