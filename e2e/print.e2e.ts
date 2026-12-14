import { type Locator, type Page, expect } from '@playwright/test'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FIXTURES, assertNetLog, axe, debugStats, expectInfo, finish, fixture, launch, recordClipboard, test, waitIndexed, waitOpen } from './app'

type PrintApi = {
  typose: { printDocument(title: string, blocks: unknown[], pages: number, confirmed: boolean): Promise<{ kind: string; pages?: number; reason?: string }> }
}

test('Print range UI, strict host document validation, and physical page cap', async () => {
  mkdirSync(FIXTURES, { recursive: true })
  const file = fixture('print-rich.md', '# Print fixture\n\n## Heading\n\nA **bold** paragraph.\n\n- one\n- two\n\n```ts\nconst value = 1\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n')
  const netlog = join(FIXTURES, 'print-host.netlog.json')
  const l = await launch({ file, netlog, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await waitIndexed(l.win)
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: 'Print print-rich.md' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText(/estimated \d+ pages/)).toBeVisible()
  await sheet.getByRole('radio', { name: 'All' }).check()
  await sheet.getByRole('button', { name: 'Continue to print…' }).click()
  await expect(card.getByRole('status').filter({ hasText: 'Print job sent' })).toBeVisible({ timeout: 30_000 })

  const before = await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  const invalid = await l.win.evaluate(async () => (window as unknown as PrintApi).typose.printDocument('unsafe', [
    { tag: 'img', src: 'https://example.invalid/image.png' }
  ], 1, false))
  expect(invalid).toMatchObject({ kind: 'refused' })
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(before)

  const cyclic = await l.win.evaluate(async () => {
    const node: { tag: string; src: string; children?: unknown[] } = { tag: 'img', src: 'data:image/png;base64,AA==' }
    node.children = [node]
    return (window as unknown as PrintApi).typose.printDocument('cyclic', [node], 1, false)
  })
  expect(cyclic).toMatchObject({ kind: 'refused' })
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(before)

  const valid = await l.win.evaluate(async () => (window as unknown as PrintApi).typose.printDocument('safe', [
    { tag: 'h2', children: [{ text: 'Heading' }] },
    { tag: 'p', children: [{ text: 'Readable ' }, { tag: 'strong', children: [{ text: 'Markdown' }] }] },
    { tag: 'table', children: [{ tag: 'thead', children: [{ tag: 'tr', children: [{ tag: 'th', children: [{ text: 'Column' }] }] }] }] }
  ], 1, false))
  expect(valid).toMatchObject({ kind: 'printed', pages: 1 })
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(before)

  const overLimit = await l.win.evaluate(async () => (window as unknown as PrintApi).typose.printDocument('many pages', [
    { tag: 'pre', children: [{ text: 'x\n'.repeat(120_000) }] }
  ], 1, true))
  expect(overLimit).toMatchObject({ kind: 'refused' })
  expect(overLimit.reason).toMatch(/physical.*(?:pages|bound)|page limit/i)
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(before)
  expect(l.pageErrors).toEqual([])
  const exit = await finish(l)
  expect(exit.code).toBe(0)
  expect(assertNetLog(netlog)).toContain('PASS: no Chromium network-stack activity')
})

test('Escape cancels the print sheet before any document is built', async () => {
  const file = fixture('print-cancel.txt', Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\n'))
  const l = await launch({ file, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await waitOpen(l.win)
  await waitIndexed(l.win)
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: 'Print print-cancel.txt' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused()
  expect(await axe(l.win)).toEqual([])
  await l.win.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
})

test('the print sheet keeps Tab inside it and gives focus back on Close', async () => {
  const file = fixture('print-focus.txt', Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\n'))
  const l = await launch({ file, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await waitOpen(l.win)
  await waitIndexed(l.win)
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  const reader = card.locator('.vl-scroller')
  await reader.focus()
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: 'Print print-focus.txt' })
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused()
  await sheet.getByRole('button', { name: 'Continue to print…' }).focus()
  await l.win.keyboard.press('Tab') // from the last control
  await expect(sheet.locator(':focus')).toHaveCount(1)
  await sheet.getByRole('radio', { name: 'Pages around current view' }).focus()
  await l.win.keyboard.press('Shift+Tab') // from the first
  await expect(sheet.locator(':focus')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(reader).toBeFocused()
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('print refuses a source that changes after its Markdown plan was built', async () => {
  const path = fixture('print-source-change.md', '# Stable source\n\nThe original content.\n')
  const l = await launch({ file: path, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await waitIndexed(l.win)
  fixture('print-source-change.md', '# Changed source\n\nThe bytes changed before print verification.\n')
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: 'Print print-source-change.md' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Continue to print…' }).click()
  await expect(card.getByRole('status').filter({ hasText: /Print failed · frozen: changed on disk/ })).toBeVisible()
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

// Since PR 128 a file rewritten in place with longer content is growth until the extend re-reads its old end, so print's
// verification could pass on first-read bytes if it ran before the extend. It asks for the refresh first and waits for it.
// Every refresh the page asks is held here until the test lets it through, so the order is the test's, not the machine's.
const holdAsks = (win: Page) => win.evaluate(() => {
  const core = (window as unknown as { typoseTest: { core: { call(m: string, p: object): Promise<unknown> } } }).typoseTest.core
  const call = core.call.bind(core)
  let release!: () => void
  const gate = new Promise<void>((done) => { release = done })
  const seen = { asked: 0 }
  Object.assign(window, { releaseAsks: release, refreshAsks: seen })
  core.call = async (m, params) => { if (m === 'refresh') { seen.asked++; await gate } return call(m, params) }
})
const asked = (win: Page) => win.evaluate(() => (window as unknown as { refreshAsks: { asked: number } }).refreshAsks.asked)
const letThrough = (win: Page) => win.evaluate(() => (window as unknown as { releaseAsks: () => void }).releaseAsks())

for (const [name, content, notice] of [
  ['a rewrite', '# Changed source\n\nThe bytes changed before print verification, and the file is longer.\n', /Print failed · frozen: changed on disk/],
  ['an append', '# Stable source\n\nThe original content.\n\nA paragraph written after the plan was built.\n', /Print failed · the file grew since this was laid out · Refresh, then print/]
] as const) {
  test(`print waits for the refresh before it verifies, and refuses ${name} of its source`, async () => {
    const path = fixture(`print-race-${name.split(' ')[1]}.md`, '# Stable source\n\nThe original content.\n')
    const l = await launch({ file: path, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
    await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
    await waitIndexed(l.win)
    await holdAsks(l.win)
    fixture(`print-race-${name.split(' ')[1]}.md`, content)
    const card = l.win.getByRole('region', { name: 'Reader card 1' })
    await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
    const sheet = card.getByRole('dialog', { name: /^Print / })
    await expect(sheet).toBeVisible()
    const before = await asked(l.win)
    await sheet.getByRole('button', { name: 'Continue to print…' }).click()
    // Print has asked, and nothing has verified or sent: it waits on the answer.
    await expect.poll(() => asked(l.win)).toBeGreaterThan(before)
    await expect(sheet.getByRole('status').filter({ hasText: 'Preparing print document' })).toBeVisible()
    await expect(card.getByRole('status').filter({ hasText: /Print (failed|job sent)/ })).toHaveCount(0)
    await letThrough(l.win)
    await expect(card.getByRole('status').filter({ hasText: notice })).toBeVisible()
    await expect(card.getByRole('status').filter({ hasText: 'Print job sent' })).toHaveCount(0)
    expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    expect(l.pageErrors).toEqual([])
    await finish(l)
  })
}

// A busy sheet disables its form, which drops the focus to the page; Escape is heard on the card, so the focus moves to Cancel.
for (const [how, start] of [
  ['a click on Continue', (sheet: Locator) => sheet.getByRole('button', { name: 'Continue to print…' }).click()],
  ['Enter on a radio', async (sheet: Locator) => { await sheet.getByRole('radio', { name: 'Pages around current view' }).focus(); await sheet.page().keyboard.press('Enter') }]
] as const) {
  test(`a busy print sheet has its focus on the sheet after ${how}, a repeated Enter leaves it open, and Escape cancels the print`, async () => {
    const path = fixture(`print-busy-${how.split(' ')[0]}.md`, '# Busy\n\nA paragraph.\n')
    const l = await launch({ file: path, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
    await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
    await waitIndexed(l.win)
    await holdAsks(l.win)
    const card = l.win.getByRole('region', { name: 'Reader card 1' })
    await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
    const sheet = card.getByRole('dialog', { name: /^Print / })
    await expect(sheet).toBeVisible()
    const before = await asked(l.win)
    await start(sheet)
    await expect.poll(() => asked(l.win)).toBeGreaterThan(before)
    await expect(sheet.getByRole('status').filter({ hasText: 'Preparing print document… Press Escape to cancel.' })).toBeVisible()
    await expect(sheet).toBeFocused()
    expect(await axe(l.win)).toEqual([])
    // A held or second Enter does not press Cancel: the sheet stays open and the print waits.
    await l.win.keyboard.down('Enter')
    await l.win.keyboard.down('Enter')
    await l.win.keyboard.up('Enter')
    await expect(sheet.getByRole('status').filter({ hasText: 'Preparing print document' })).toBeVisible()
    await expect(sheet).toBeFocused()
    await l.win.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await letThrough(l.win)
    // The print was cancelled, not sent: no notice of a job or a failure follows the answer.
    await l.win.waitForTimeout(500)
    await expect(card.locator('.banner')).toHaveCount(0)
    expect(l.pageErrors).toEqual([])
    await finish(l)
  })
}

// The sheet keeps Tab, not Ctrl+C. The copy gives back its own charge, and leaves the print's. Raw prints as Rows does; it
// isn't here because its own share moves too: the copy's notice makes the card shorter.
for (const [lens, name, content, copied] of [
  ['Rows', 'print-copy.jsonl', '{"place":"North"}\n{"place":"South"}\n', '{"place":"North"}\n'],
  ['Grid', 'print-copy.csv', 'place,count\nNorth,10\nSouth,20\n', 'North']
] as const) {
  test(`${lens}: Ctrl+C while a print is prepared copies, and the print keeps its charge`, async () => {
    const l = await launch({ file: fixture(name, content), hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
    const clipboard = await recordClipboard(l.app)
    const card = l.win.getByRole('region', { name: 'Reader card 1' })
    if (lens === 'Rows') await card.locator('.jsonl-row').filter({ hasText: 'North' }).click({ timeout: 30_000 })
    else {
      await expect(card.getByRole('grid', { name: 'CSV grid' })).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
      await card.getByRole('gridcell', { name: 'North', exact: true }).click()
    }
    await holdAsks(l.win)
    await expect.poll(() => asked(l.win)).toBeGreaterThan(0) // the follow timer's ask is parked: only print's counts below
    const charged = async () => (await debugStats(l.win)).ledger.rendererCache
    const before = await charged(), asks = await asked(l.win)
    await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
    const sheet = card.getByRole('dialog', { name: `Print ${name}` })
    await sheet.getByRole('button', { name: 'Continue to print…' }).click()
    await expect.poll(() => asked(l.win)).toBeGreaterThan(asks) // its document is built and charged
    await expect(sheet).toBeFocused()
    const printing = await charged()
    expect(printing).toBeGreaterThan(before)
    await l.win.keyboard.press('ControlOrMeta+c')
    await expect.poll(async () => (await clipboard()).at(-1)).toBe(copied)
    await expect.poll(charged).toBe(printing)
    await letThrough(l.win)
    await expect(card.getByRole('status').filter({ hasText: 'Print job sent' })).toBeVisible({ timeout: 30_000 })
    await expect.poll(charged).toBe(before)
    expect(l.pageErrors).toEqual([])
    await finish(l)
  })
}

// The refresh a print asks answers Memory when the budget can't hold the growth, and print goes on with what it laid out.
// The verification after it must not fail for the same refusal: the growth's extend is refused for memory there too.
test('print over an append whose extend the budget refuses still sends what was laid out', async () => {
  const path = fixture('print-race-memory.md', '# Stable source\n\nThe original content.\n')
  const l = await launch({ file: path, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await waitIndexed(l.win)
  await holdAsks(l.win)
  await expect.poll(() => asked(l.win)).toBeGreaterThan(0) // the follow timer's ask is parked: only print's counts below
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: /^Print / })
  await expect(sheet).toBeVisible()
  const before = await asked(l.win)
  await sheet.getByRole('button', { name: 'Continue to print…' }).click()
  await expect.poll(() => asked(l.win)).toBeGreaterThan(before)
  const { ledger } = await debugStats(l.win)
  await debugStats(l.win, { limit: ledger.used })
  appendFileSync(path, '\nA paragraph written later.\n')
  await letThrough(l.win)
  await expect(card.getByRole('status').filter({ hasText: 'Print job sent' })).toBeVisible()
  await expect(card.getByRole('status').filter({ hasText: /Print failed/ })).toHaveCount(0)
  await debugStats(l.win, { limit: ledger.limit })
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Refresh, then print: Rendered built again over the longer file opens its sheet, with its lines', async () => {
  const path = fixture('print-after-refresh.md', '# One\n\nfirst\n')
  const l = await launch({ file: path, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await expect(l.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await waitIndexed(l.win)
  const card = l.win.getByRole('region', { name: 'Reader card 1' })
  appendFileSync(path, '\nsecond\n\nthird\n\nfourth\n')
  await card.locator('.banner').filter({ hasText: 'File grew · Refresh' }).getByRole('button', { name: 'Refresh' }).click()
  await expect(l.win.locator('.md-scroller')).toContainText('fourth')
  await expectInfo(card, / · UTF-8 · 9 lines$/)
  await (await l.app.browserWindow(l.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = card.getByRole('dialog', { name: 'Print print-after-refresh.md' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('9 lines · estimated 1 pages')).toBeVisible()
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the print diagram sanitizer drops SMIL animation but keeps the drawing', async () => {
  const l = await launch({ file: fixture('print-svg.txt', 'x\n'), hooks: true })
  await waitOpen(l.win)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L5 5"><animateMotion dur="1s" path="M0 0L1 1"><mpath href="#p"/></animateMotion>'
    + '<animateTransform attributeName="transform" type="scale" values="1;1" dur="1s"/><animate attributeName="d" dur="1s"/><set attributeName="d" to="M0 0"/></path></svg>'
  const out = await l.win.evaluate(svg => (window as unknown as { typoseSanitizeDiagramSvg: (svg: string) => string }).typoseSanitizeDiagramSvg(svg), svg)
  for (const name of ['animateMotion', 'animateTransform', 'mpath', 'animate', 'set']) expect(out.toLowerCase()).not.toContain(`<${name.toLowerCase()}`)
  expect(out).toContain('<path d="M0 0L5 5"')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})
