// Live tail (Z95, brief §7.9 "File still being written"): Raw shows the lines another program appends, without a
// Reload. Nothing is read between an append and the refresh that finds it: until the after-check tolerates growth, a
// page read then still freezes the document. So each append waits for the reads before it to end, and nothing scrolls.
import { type Page, expect } from '@playwright/test'
import { appendFileSync, closeSync, openSync, writeSync } from 'node:fs'
import { type TestHooks, debugStats, expectInfo, finish, fixture, holdReply, launch, recordClipboard, test, visibleRows, waitIndexed, waitOpen } from './app'

/** What the card's status said at each change from here on, "|" and the line count it holds at rest, and " +bar" while
 *  the progress line showed. */
async function watchStatus(win: Page): Promise<() => Promise<string[]>> {
  await win.evaluate(() => {
    const card = document.querySelector('.reader-card')!, seen: string[] = []
    Object.assign(window, { statuses: seen })
    new MutationObserver(() => {
      const status = card.querySelector('.card-status')
      seen.push(`${status?.textContent ?? ''}|${status?.getAttribute('data-lines') ?? ''}` + (card.querySelector('.progress-line') ? ' +bar' : ''))
    }).observe(card, { childList: true, characterData: true, subtree: true })
  })
  return () => win.evaluate(() => (window as unknown as { statuses: string[] }).statuses)
}

/** No read is in flight in the core. */
const settled = (win: Page) => expect.poll(async () => (await debugStats(win)).tasks).toBe(0)

test('an append shows in Raw without Reload, followed at the end, with the status settled and the focus where it was', async () => {
  const file = fixture('live-tail-short.log', 'first\nsecond, unterminated')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(2)
  await win.locator('.vl-scroller').focus()
  const statuses = await watchStatus(win)
  await settled(win)

  // The old last line had no newline: it is fetched again, completed, and the new lines come after it.
  appendFileSync(file, ' now ended\nthird\nfourth\n')
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['first', 'second, unterminated now ended', 'third', 'fourth'])
  await expect(win.locator('.card-status')).toHaveAttribute('data-lines', '4')
  expect((await statuses()).filter((s) => !/^\|[2-4]$/.test(s))).toEqual([]) // no "Indexing…", no bar
  await expect(win.locator('.vl-scroller')).toBeFocused()
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await expect(win.locator('.banner')).toHaveCount(0)
  await expectInfo(win, / · UTF-8 · 4 lines$/)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a view not at the end stays put while the count grows; at the end, it follows', async () => {
  const line = (n: number) => `line ${n}\n`
  const file = fixture('live-tail-long.log', Array.from({ length: 500 }, (_, n) => line(n + 1)).join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(500)
  await settled(win)

  appendFileSync(file, line(501))
  await expectInfo(win, / · UTF-8 · 501 lines$/)
  expect((await visibleRows(win))[0]).toEqual({ line: 1, text: 'line 1' })

  // To the end (a scroll, not a key, so nothing else moves it), and the reads there end before the next append.
  await win.locator('.vl-scroller').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect.poll(async () => (await visibleRows(win)).at(-1)).toEqual({ line: 501, text: 'line 501' })
  await settled(win)
  appendFileSync(file, line(502) + line(503))
  await expect.poll(async () => (await visibleRows(win)).at(-1)).toEqual({ line: 503, text: 'line 503' })
  await expectInfo(win, / · UTF-8 · 503 lines$/)
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a Raw lens mounted again over a grown card shows the new lines', async () => {
  const file = fixture('live-tail-remount.md', 'one\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await win.getByRole('tab', { name: 'Raw', exact: true }).click()
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(1)
  await settled(win)
  appendFileSync(file, 'two\nthree\n')
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['one', 'two', 'three'])
  await settled(win)
  await win.getByRole('tab', { name: 'Rendered', exact: true }).click()
  await expect(win.locator('.rendered-host')).toBeVisible()
  await win.getByRole('tab', { name: 'Raw', exact: true }).click()
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['one', 'two', 'three'])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test("a growth the memory budget can't hold says so, unfrozen, and Retry follows once it can", async () => {
  const file = fixture('live-tail-memory.log', 'one\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(1)
  await settled(win)
  const { ledger } = await debugStats(win)
  await debugStats(win, { limit: ledger.used }) // no room: the extend is refused, and the document stays as it was
  appendFileSync(file, 'two\n')
  await expect(win.locator('.banner')).toHaveText("Can't follow · memory budget is full · Retry")
  await expectInfo(win, / · UTF-8 · 1 line$/)
  await debugStats(win, { limit: ledger.limit })
  await win.locator('.banner-button').click()
  await expect(win.locator('.banner')).toHaveCount(0)
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['one', 'two'])
  await expect(win.locator('.card-status')).toHaveAttribute('data-lines', '2')
  await expect(win.locator('.vl-scroller')).toBeFocused() // the button went with the banner
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await expectInfo(win, / · UTF-8 · 2 lines$/)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

const line = (n: number) => `line ${n}
`
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i)).join('')

test('reads alone extend: with the poll held, scrolling finds the growth, and no banner ever shows', async () => {
  const file = fixture('live-tail-reads.log', lines(1, 5000))
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(5000)
  await settled(win)
  // The poll's first refresh answer is held, so it is busy and asks no more: only a read can find the growth.
  await holdReply(win, 'refresh', 'releasePoll', true)
  await expect.poll(() => win.evaluate(() => typeof (window as unknown as Record<string, unknown>).releasePoll), { timeout: 10_000 }).toBe('function')
  await win.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { bannersSeen: seen })
    new MutationObserver(() => { for (const b of document.querySelectorAll('.banner')) seen.push(b.textContent ?? '') })
      .observe(document.body, { childList: true, characterData: true, subtree: true })
  })
  appendFileSync(file, lines(5001, 5200))
  for (const f of [0.5, 0, 0.25, 0.75, 0.1, 0.9]) {
    await win.locator('.vl-scroller').evaluate((el, f) => { el.scrollTop = f * el.scrollHeight }, f)
    await expect.poll(async () => (await visibleRows(win)).length).toBeGreaterThan(0)
    await settled(win)
  }
  // The growth is found by a read; scrolling to the end shows it.
  await expect.poll(async () => {
    await win.locator('.vl-scroller').evaluate((el) => { el.scrollTop = el.scrollHeight })
    return (await visibleRows(win)).at(-1)
  }).toEqual({ line: 5200, text: 'line 5200' })
  await expectInfo(win, / · UTF-8 · 5,200 lines$/)
  expect(await win.evaluate(() => (window as unknown as { bannersSeen: string[] }).bannersSeen)).toEqual([])
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await win.evaluate(() => (window as unknown as { releasePoll: () => void }).releasePoll())
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a tab that grew while another was shown, shown again: the new lines and count, no banner', async () => {
  const a = fixture('live-tail-inactive-a.log', 'one\ntwo\n')
  const b = fixture('live-tail-inactive-b.txt', 'B\n')
  const l = await launch({ hooks: true, file: a })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(2)
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), b)
  await expect(win.locator('.card-name')).toHaveText('live-tail-inactive-b.txt')
  await waitOpen(win)
  appendFileSync(a, 'three\nfour\n')
  await win.getByRole('tab', { name: 'live-tail-inactive-a.log', exact: true }).click()
  await expect(win.locator('.card-name')).toHaveText('live-tail-inactive-a.log')
  await waitOpen(win)
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['one', 'two', 'three', 'four'])
  await expectInfo(win, / · UTF-8 · 4 lines$/)
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('an old end rewritten along with an append is a change on disk: the banner over the first-read rows, and Reload shows the new file', async () => {
  const file = fixture('live-tail-rewrite.log', 'alpha\nbravo\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(2)
  await settled(win)
  const fd = openSync(file, 'r+') // `bravo` (bytes 6 to 11) becomes `BRAVO`, in place
  writeSync(fd, 'BRAVO', 6)
  closeSync(fd)
  appendFileSync(file, 'charlie\n')
  await expect(win.locator('.banner')).toHaveText('Changed on disk · Reload (Ctrl+R)')
  expect((await visibleRows(win)).map((r) => r.text)).toEqual(['alpha', 'bravo'])
  await win.locator('.banner').getByRole('button', { name: 'Reload (Ctrl+R)' }).click()
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['alpha', 'BRAVO', 'charlie'])
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '2')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('JSONL Rows shows appended records without Reload, and a half-written last line, once finished, counts as parsed', async () => {
  const record = (n: number, msg = `record ${n}`) => JSON.stringify({ ts: `2026-11-28T12:00:0${n}.000Z`, type: 'info', msg })
  const file = fixture('live-tail-rows.jsonl', `${record(1)}\n${record(2)}\n`)
  const l = await launch({ hooks: true, file })
  const { win } = l
  const rows = win.locator('[data-lens="rows"]'), row = (line: number) => rows.locator(`.jsonl-entry[data-line="${line}"]`)
  await expect(rows).toBeVisible({ timeout: 30_000 })
  await expectInfo(win, '2 lines · 2 parsed · 0 failed · 0 blank · Generic JSONL')
  await settled(win)

  // The last line is cut off inside a string: counted as failed, for now.
  const half = record(4, 'record 4, written in two parts')
  appendFileSync(file, `${record(3)}\n${half.slice(0, 30)}`)
  await expect(row(2).locator('.text')).toHaveText('record 3')
  await expectInfo(win, '4 lines · 3 parsed · 1 failed · 0 blank · Generic JSONL')
  await expect(row(3).locator('.jsonl-row')).toHaveClass(/structured-problem/)
  await settled(win)
  appendFileSync(file, `${half.slice(30)}\n`)
  await expect(row(3).locator('.text')).toHaveText('record 4, written in two parts')
  await expectInfo(win, '4 lines · 4 parsed · 0 failed · 0 blank · Generic JSONL')
  await expect(row(3).locator('.jsonl-row')).not.toHaveClass(/structured-problem/)
  await expect(rows).toHaveAttribute('data-gen', '1')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('JSONL Rows not at the end stays put while the count grows; at the end, it follows, and so does the last page of Table', async () => {
  const record = (n: number) => JSON.stringify({ type: 'info', msg: `record ${n}` }) + '\n'
  const file = fixture('live-tail-rows-long.jsonl', Array.from({ length: 300 }, (_, n) => record(n + 1)).join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  const rows = win.locator('[data-lens="rows"]'), row = (line: number) => rows.locator(`.jsonl-entry[data-line="${line}"]`)
  await expect(rows).toBeVisible({ timeout: 30_000 })
  await expectInfo(win, '300 lines · 300 parsed · 0 failed · 0 blank · Generic JSONL')
  await settled(win)

  appendFileSync(file, record(301))
  await expectInfo(win, '301 lines · 301 parsed · 0 failed · 0 blank · Generic JSONL')
  await expect(row(0)).toBeInViewport()

  // To the end (a scroll, not a key, so nothing else moves it), and the reads there end before the next append.
  await rows.locator('.structured-view').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(row(300).locator('.text')).toHaveText('record 301')
  await settled(win)
  appendFileSync(file, record(302) + record(303))
  await expect(row(302).locator('.text')).toHaveText('record 303')
  await expect(row(302)).toBeInViewport()
  await expectInfo(win, '303 lines · 303 parsed · 0 failed · 0 blank · Generic JSONL')

  await win.getByRole('tab', { name: 'Table', exact: true }).click()
  await expect(win.getByRole('cell', { name: '"record 303"', exact: true })).toBeVisible() // the source text
  await settled(win)
  appendFileSync(file, record(304))
  await expect(win.getByRole('cell', { name: '"record 304"', exact: true })).toBeVisible()
  // Records past a full page turn it, as the end is followed.
  await settled(win)
  appendFileSync(file, Array.from({ length: 100 }, (_, n) => record(305 + n)).join(''))
  await expect(win.getByRole('cell', { name: '"record 404"', exact: true })).toBeVisible()
  await expect(win.getByRole('button', { name: 'Previous rows', exact: true })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('JSONL Table not at the end, drawn again as its file grows: the same page, the focused row and the selected one', async () => {
  const record = (n: number) => JSON.stringify({ type: 'info', msg: `record ${n}` }) + '\n'
  const file = fixture('live-tail-table.jsonl', Array.from({ length: 300 }, (_, n) => record(n + 1)).join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await expectInfo(win, '300 lines · 300 parsed · 0 failed · 0 blank · Generic JSONL')
  await win.getByRole('tab', { name: 'Table', exact: true }).click()
  const range = win.locator('.structured-pagination span', { hasText: 'Source lines' })
  const row = (line: number) => win.locator('table.jsonl-table tbody tr').filter({ has: win.locator(`th:text-is("${line}")`) })
  await expect(range).toHaveText(/^Source lines 1–100/)
  await row(50).click()
  await row(10).focus()
  await settled(win)

  // A record with a key of its own: the columns change, so the page is drawn again.
  appendFileSync(file, JSON.stringify({ type: 'info', msg: 'record 301', extra: 1 }) + '\n')
  await expect(win.locator('table.jsonl-table thead th:text-is("extra")')).toBeVisible()
  await expect(win.locator('.card-status')).toHaveAttribute('data-lines', '301')
  await expect(range).toHaveText(/^Source lines 1–100/)
  await expect(row(10)).toBeFocused()
  await expect(row(50)).toHaveAttribute('aria-selected', 'true')
  await expect(win.locator('.banner')).toHaveCount(0)
  await expectInfo(win, '301 lines · 301 parsed · 0 failed · 0 blank · Generic JSONL')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('JSONL Table: a source update while Go to is answering keeps the navigation', async () => {
  const record = (n: number) => JSON.stringify({ type: 'info', msg: `record ${n}` }) + '\n'
  const file = fixture('live-tail-table-goto.jsonl', Array.from({ length: 300 }, (_, n) => record(n + 1)).join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await expectInfo(win, '300 lines · 300 parsed · 0 failed · 0 blank · Generic JSONL')
  await win.getByRole('tab', { name: 'Table', exact: true }).click()
  const range = win.locator('.structured-pagination span', { hasText: 'Source lines' })
  await expect(range).toHaveText(/^Source lines 1–100/)
  await settled(win)
  await holdReply(win, 'structuredRows', 'releaseRows', true)
  await win.keyboard.press('ControlOrMeta+g')
  await win.locator('.go-to-bar input').fill('250')
  await win.locator('.go-to-bar input').press('Enter')
  await expect.poll(() => win.evaluate(() => typeof (window as unknown as Record<string, unknown>).releaseRows), { timeout: 10_000 }).toBe('function')
  // A record with a key of its own: the source takes it in, and the held answer is the only one still to come.
  appendFileSync(file, JSON.stringify({ type: 'info', msg: 'record 301', extra: 1 }) + '\n')
  await expectInfo(win, '301 lines · 301 parsed · 0 failed · 0 blank · Generic JSONL')
  await win.evaluate(() => (window as unknown as { releaseRows: () => void }).releaseRows())
  await expect(range).toHaveText(/^Source lines 250–/)
  await expect(win.locator('table.jsonl-table tbody tr').filter({ has: win.locator('th:text-is("250")') })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('JSONL Table at the end, drawn again as its file grows: focus on a paging button stays on it', async () => {
  const record = (n: number) => JSON.stringify({ type: 'info', msg: `record ${n}` }) + '\n'
  const file = fixture('live-tail-table-button.jsonl', Array.from({ length: 150 }, (_, n) => record(n + 1)).join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await expectInfo(win, '150 lines · 150 parsed · 0 failed · 0 blank · Generic JSONL')
  await win.getByRole('tab', { name: 'Table', exact: true }).click()
  await win.getByRole('button', { name: 'Next rows', exact: true }).click()
  await expect(win.getByRole('cell', { name: '"record 150"', exact: true })).toBeVisible()
  const previous = win.getByRole('button', { name: 'Previous rows', exact: true })
  await previous.focus()
  await settled(win)
  appendFileSync(file, record(151))
  await expect(win.getByRole('cell', { name: '"record 151"', exact: true })).toBeVisible()
  await expect(previous).toBeFocused()
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Transcript follows a growing Claude Code session: scrolled up it stays put, at the end it follows, a tool result written later nests under its open call, and a file of two records becomes a Transcript at its third', async () => {
  const record = (type: string, uuid: string, parentUuid: string | null, content: unknown) =>
    JSON.stringify({ type, uuid, parentUuid, timestamp: '2026-11-29T10:00:00.000Z', message: { role: type, content } }) + '\n'
  const turns = Array.from({ length: 12 }, (_, n) => record(n % 2 ? 'assistant' : 'user', `m${n}`, n ? `m${n - 1}` : null, `Turn ${n}`)).join('')
  const file = fixture('live-tail-transcript.jsonl', turns)
  const l = await launch({ hooks: true, file })
  const { win } = l
  const transcript = win.locator('[data-lens="transcript"]'), scroller = transcript.locator('.structured-view')
  const turn = (n: number) => transcript.locator(`.transcript-turn[data-line="${n}"]`)
  await expect(transcript.getByText('Turn 11', { exact: true })).toBeAttached({ timeout: 30_000 })
  await settled(win)
  // Scrolled up, the view's top edge 10 px inside turn 3: a turn appended comes in below, and turn 4 stays where it was.
  // (A redraw that measured turn 3 before its text was laid out would put turn 4 a text block's height too high.)
  const top = async () => turn(4).evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.structured-view')!.getBoundingClientRect().top))
  await scroller.evaluate((el) => { el.scrollTop = (el.querySelector('.transcript-turn[data-line="4"]') as HTMLElement).offsetTop - 10 })
  const before = await top()
  appendFileSync(file, record('assistant', 'a12', 'm11', [{ type: 'text', text: 'Reading the notes' }, { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'notes.md' } }]))
  const call = transcript.locator('.transcript-tool[data-tool-id="t1"]')
  await expect(call).toBeAttached()
  expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1) // a rounded pixel

  // At the end, with the call open: its result, written later, nests under it, which stays open, and the view follows.
  await call.locator('summary').click()
  await settled(win)
  await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight })
  appendFileSync(file, record('user', 'r13', 'a12', [{ type: 'tool_result', tool_use_id: 't1', content: 'Result of the read' }]) + record('assistant', 'a14', 'r13', 'The last answer'))
  await expect(call.locator('.transcript-tool-result')).toHaveText(/Result of the read/)
  await expect(transcript.getByText('The last answer', { exact: true })).toBeInViewport()
  await expect(turn(13)).toHaveCount(0) // never a turn of its own
  await expect(transcript.locator('.transcript-turn')).toHaveCount(14)

  // Two records: not a transcript yet. The third adds the lens, and the view stays in Rows.
  const short = fixture('live-tail-transcript-short.jsonl', record('user', 'v0', null, 'Only question') + record('assistant', 'v1', 'v0', 'Only answer'))
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), short)
  await expect(win.locator('.card-name')).toHaveText('live-tail-transcript-short.jsonl')
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await expect(win.getByRole('tab', { name: 'Transcript', exact: true })).toHaveCount(0)
  await settled(win)
  appendFileSync(short, record('user', 'v2', 'v1', 'A third record'))
  await expect(win.getByRole('tab', { name: 'Transcript', exact: true })).toBeEnabled()
  await expect(win.locator('[data-lens="rows"]')).toBeVisible()
  await win.getByRole('tab', { name: 'Transcript', exact: true }).click()
  await expect(transcript.locator('.transcript-turn')).toHaveCount(3)
  await expect(transcript.getByText('A third record', { exact: true })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a Codex session opens in Transcript: turns in file order, reasoning behind Thinking, a call with its output nested, and an appended record adds a turn', async () => {
  const record = (n: number, type: string, payload: unknown) =>
    JSON.stringify({ timestamp: `2026-11-29T10:00:0${n}.000Z`, ordinal: n, type, payload }) + '\n'
  const item = (n: number, payload: unknown) => record(n, 'response_item', payload)
  const blocks = (type: string, text: string) => [{ type, text }]
  const file = fixture('live-tail-codex.jsonl', [
    record(0, 'session_meta', { id: 'session-fixture', cwd: '/work', cli_version: '0.0.0', originator: 'fixture' }),
    record(1, 'turn_context', { cwd: '/work', model: 'fixture-model' }),
    item(2, { type: 'message', role: 'user', content: blocks('input_text', 'List the files') }),
    item(3, { type: 'reasoning', summary: blocks('summary_text', 'Listing them first'), encrypted_content: 'x' }),
    item(4, { type: 'function_call', name: 'list_files', arguments: '{"path":"."}', call_id: 'call_1' }),
    record(5, 'event_msg', { type: 'token_count', info: null }),
    item(6, { type: 'function_call_output', call_id: 'call_1', output: 'notes.md' }),
    item(7, { type: 'message', role: 'assistant', content: blocks('output_text', 'One file: notes.md') })
  ].join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  const transcript = win.locator('[data-lens="transcript"]')
  await expect(transcript.getByText('One file: notes.md', { exact: true })).toBeVisible({ timeout: 30_000 })
  await settled(win)
  // The output is never a turn of its own; the records outside the conversation are session events, hidden.
  await expect(transcript.locator('.transcript-turn > h2')).toHaveText([/^User · /, /^Assistant · /, /^Assistant · /, /^Assistant · /])
  await expect(transcript.locator('.transcript-turn[data-line="6"]')).toHaveCount(0)
  await expect(transcript.getByText('Show 3 session events')).toBeVisible()
  await expect(transcript.locator('.transcript-turn[data-line="3"] > details > summary')).toHaveText(['Thinking', 'Message metadata'])
  // The call's arguments parse from their JSON string, as an OpenAI call's do, and its output nests under it.
  const call = transcript.locator('.transcript-tool[data-tool-id="call_1"]')
  await expect(call.locator('summary')).toHaveText('list_files(path: ".")')
  await call.locator('summary').click()
  await expect(call.locator('.transcript-tool-result')).toContainText('notes.md')
  // An appended record adds a turn, without a Reload.
  await settled(win)
  appendFileSync(file, item(8, { type: 'message', role: 'user', content: blocks('input_text', 'Thanks') }))
  await expect(transcript.getByText('Thanks', { exact: true })).toBeVisible()
  await expect(transcript.locator('.transcript-turn')).toHaveCount(5)
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Transcript shown over a session that grew in Rows: a first page a re-finish made Stale is asked again, and follows', async () => {
  const record = (n: number) => {
    const role = n % 2 ? 'assistant' : 'user'
    return JSON.stringify({ type: role, uuid: `m${n}`, parentUuid: n ? `m${n - 1}` : null, message: { role, content: `Turn ${n}` } }) + '\n'
  }
  const records = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => record(from + i)).join('')
  const file = fixture('live-tail-transcript-stale.jsonl', records(0, 2_000))
  const l = await launch({ hooks: true, file })
  const { win } = l
  const transcript = win.locator('[data-lens="transcript"]'), range = transcript.locator('.structured-pagination span')
  await expect(range).toHaveText('1–20 of 2000', { timeout: 30_000 })
  await win.getByRole('tab', { name: 'Rows', exact: true }).click()
  await expect(win.locator('[data-lens="rows"]')).toBeVisible()
  await settled(win)
  appendFileSync(file, records(2_000, 2_004))
  await expectInfo(win, '2,004 lines · 2,004 parsed · 0 failed · 0 blank · claude-code-v1')
  await settled(win)
  // Picking Transcript asks for a re-finish, whose reply is held. The first page is asked once the core has the new
  // order, so it's answered `Stale` before the finish's reply lands.
  await holdReply(win, 'structuredTranscriptFinish', 'releaseFinish', true)
  await win.evaluate(() => {
    const w = window as unknown as Record<string, unknown> & { typoseTest: TestHooks }
    const core = w.typoseTest.core, call = core.call.bind(core)
    let first = true
    core.call = async (method, params) => {
      if (method !== 'structuredTranscript' || !first) return call(method, params)
      first = false
      while (typeof w.releaseFinish !== 'function') await new Promise((done) => setTimeout(done, 10))
      return call(method, params).catch((error: { code?: string }) => {
        w.firstPage = error.code
        throw error
      })
    }
  })
  await win.getByRole('tab', { name: 'Transcript', exact: true }).click()
  await expect.poll(() => win.evaluate(() => (window as unknown as { firstPage?: string }).firstPage)).toBe('Stale')
  await win.evaluate(() => (window as unknown as { releaseFinish: () => void }).releaseFinish())
  await expect(range).toHaveText('1–20 of 2004')
  await expect(transcript.locator('.transcript-turn')).toHaveCount(20)
  // And it follows the file from there.
  await settled(win)
  appendFileSync(file, record(2_004))
  await expect(range).toHaveText('1–20 of 2005')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

// PR 9: Grid, Tree and Rendered keep what they built and say the file grew; Refresh builds them again in place. The
// banner text is read from the card, and each test waits on it, never on a sleep.
const grew = (win: Page) => win.locator('.banner').filter({ hasText: 'File grew · Refresh' })

test('Grid shows what it built while its CSV grows, says so, and Refresh builds it again in place', async () => {
  const file = fixture('live-tail-grid.csv', 'name,qty\nalpha,1\nbeta,2\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const grid = win.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(grid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(grid.getByRole('row').filter({ hasText: 'beta' })).toBeVisible()
  await settled(win)
  const before = await win.locator('.grid-host').getAttribute('data-gen')

  appendFileSync(file, 'gamma,3\n')
  await expect(grew(win)).toBeVisible()
  await expect(grid.getByRole('row').filter({ hasText: 'gamma' })).toHaveCount(0) // it has not moved by itself
  await expectInfo(win, /^2 rows/)
  await grew(win).getByRole('button', { name: 'Refresh' }).focus()
  await win.keyboard.press('Enter')
  await expect(grid.getByRole('row').filter({ hasText: 'gamma' })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  await expect(win.locator('.grid-host:focus-within')).toHaveCount(1)
  await expect(win.locator('.grid-host')).toHaveAttribute('data-gen', before!)
  await expectInfo(win, /^3 rows/)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a JSON Tree says the file grew and rebuilds on Refresh: the text after the value is a problem the new build reports', async () => {
  const file = fixture('live-tail-tree.json', '{"a":1}\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const tree = win.locator('[data-lens="tree"]')
  await expect(tree).toBeVisible({ timeout: 30_000 })
  await expect(tree.locator('.tree-row').first()).toBeVisible()
  await settled(win)
  appendFileSync(file, '{"b":2}\n')
  await expect(grew(win)).toBeVisible()
  await expect(win.locator('.structured-problem')).toHaveCount(0)
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(win.locator('.structured-problem').filter({ hasText: 'unexpected data after the value' })).toBeVisible()
  await expect(grew(win)).toHaveCount(0)
  await expect(win.locator('[data-lens="tree"]')).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  await expect(win.locator('.structured-host:focus-within, [data-lens="tree"]:focus-within')).toHaveCount(1)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a YAML Tree says the file grew and rebuilds on Refresh over the whole of the longer file, its model charged once', async () => {
  const file = fixture('live-tail-tree.yaml', 'first: one\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const tree = win.locator('[data-lens="tree"]')
  await expect(tree.locator('.tree-row').filter({ hasText: 'first' })).toBeVisible({ timeout: 30_000 })
  await settled(win)
  const appended = 'second: appended\n'
  appendFileSync(file, appended)
  await expect(grew(win)).toBeVisible()
  await expect(tree.locator('.tree-row').filter({ hasText: 'second' })).toHaveCount(0)
  await settled(win)
  const before = (await debugStats(win)).ledger.used
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(tree.locator('.tree-row').filter({ hasText: 'second' })).toBeVisible()
  await expect(tree.locator('.tree-row').filter({ hasText: 'first' })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  // The old worker went at the swap, and its model charge with it: what is left is the new model's, 128 a byte more.
  await expect.poll(async () => (await debugStats(win)).ledger.used - before).toBe(appended.length * 128)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Rendered Markdown says the file grew, keeps its blocks, and Refresh renders the longer file; a switch after growth renders it fresh', async () => {
  const file = fixture('live-tail-rendered.md', '# One\n\nfirst paragraph\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const rendered = win.locator('.md-scroller')
  await expect(rendered).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await settled(win)
  appendFileSync(file, '\nsecond paragraph\n')
  await expect(grew(win)).toBeVisible()
  await expect(rendered).not.toContainText('second paragraph')
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(rendered).toContainText('second paragraph')
  await expect(win.locator('.banner')).toHaveCount(0)
  await expect(win.locator('.rendered-host:focus-within')).toHaveCount(1)
  await expect(win.locator('.rendered-host')).toHaveAttribute('data-gen', '1')

  // Raw follows the next append; Rendered, chosen after it, is built over the file as it is: no banner on a fresh build.
  await win.getByRole('tab', { name: 'Raw', exact: true }).click()
  await settled(win)
  appendFileSync(file, '\nthird paragraph\n')
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toContain('third paragraph')
  await win.getByRole('tab', { name: 'Rendered', exact: true }).click()
  await expect(win.locator('.md-scroller')).toContainText('third paragraph')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Find keeps the results of the file as it was when it ran, says the file grew, and Search again counts the longer file', async () => {
  const file = fixture('live-tail-find.log', 'needle one\nplain\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await waitOpen(win)
  expect(await waitIndexed(win)).toBe(2)
  await settled(win)
  await win.evaluate(() => new Promise(requestAnimationFrame))
  await win.keyboard.press('ControlOrMeta+f')
  const bar = win.getByRole('search')
  await bar.getByRole('searchbox').fill('needle')
  await expect(bar.getByRole('status')).toHaveText('1 of 1', { timeout: 30_000 })
  await settled(win)
  appendFileSync(file, 'needle two\n')
  await expect(bar.getByRole('status')).toHaveText('1 of 1 · File grew')
  await bar.getByRole('button', { name: 'Search again' }).click()
  await expect(bar.getByRole('status')).toHaveText(/^[12] of 2$/)
  await expect(bar.getByRole('button', { name: 'Search again' })).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Find under Grid: Search again builds the Grid again over the longer file, and counts that', async () => {
  const file = fixture('live-tail-grid-find.csv', 'name\nneedle1\nplain\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.getByRole('grid', { name: 'CSV grid', exact: true })).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await settled(win)
  await win.evaluate(() => new Promise(requestAnimationFrame))
  await win.keyboard.press('ControlOrMeta+f')
  const bar = win.getByRole('search')
  await bar.getByRole('searchbox').fill('needle')
  await expect(bar.getByRole('status')).toHaveText('1 of 1', { timeout: 30_000 })
  await settled(win)
  appendFileSync(file, 'needle2\n')
  await expect(bar.getByRole('status')).toHaveText('1 of 1 · File grew')
  await bar.getByRole('button', { name: 'Search again' }).click()
  await expect(bar.getByRole('status')).toHaveText(/^[12] of 2$/)
  await expect(bar.getByRole('button', { name: 'Search again' })).toHaveCount(0)
  await expect(grew(win)).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

for (const [lens, name, text, appended] of [
  ['Rendered', 'live-tail-back.md', '# One\n\nfirst paragraph\n', '\nsecond paragraph\n'],
  ['Grid', 'live-tail-back.csv', 'name,qty\nfirst,1\n', 'second,2\n']
]) test(`${lens} still says the file grew after another tab was shown, and Refresh shows the rest`, async () => {
  const file = fixture(name, text)
  const l = await launch({ hooks: true, file: [file, fixture('live-tail-back-other.txt', 'other\n')] })
  const { win } = l
  const back = win.getByRole('tab', { name, exact: true }), host = win.locator(lens === 'Grid' ? '.grid-host' : '.md-scroller')
  await expect(win.locator('.vl-row .text').first()).toHaveText('other') // the second file has opened, and is the one shown
  await back.click()
  await expect(host).toContainText('first', { timeout: 30_000 })
  await settled(win)
  appendFileSync(file, appended)
  await expect(grew(win)).toBeVisible()
  await win.getByRole('tab', { name: 'live-tail-back-other.txt', exact: true }).click()
  await expect(win.locator('.vl-row .text').first()).toHaveText('other')
  await back.click()
  await expect(host).toContainText('first')
  await expect(host).not.toContainText('second')
  await expect(grew(win)).toBeVisible()
  await grew(win).getByRole('button', { name: 'Refresh' }).click()
  await expect(host).toContainText('second')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a JSON Tree still says the file grew after another tab was shown, before and after a Refresh', async () => {
  const file = fixture('live-tail-back.json', '{"a":1}\n')
  const l = await launch({ hooks: true, file: [file, fixture('live-tail-back-json-other.txt', 'other\n')] })
  const { win } = l
  const back = win.getByRole('tab', { name: 'live-tail-back.json', exact: true })
  await expect(win.locator('.vl-row .text').first()).toHaveText('other')
  await back.click()
  await expect(win.locator('[data-lens="tree"] .tree-row').first()).toBeVisible({ timeout: 30_000 })
  await settled(win)
  for (const appended of ['{"b":2}\n', '{"c":3}\n']) {
    appendFileSync(file, appended)
    await expect(grew(win)).toBeVisible()
    await win.getByRole('tab', { name: 'live-tail-back-json-other.txt', exact: true }).click()
    await expect(win.locator('.vl-row .text').first()).toHaveText('other')
    await back.click()
    await expect(win.locator('[data-lens="tree"] .tree-row').first()).toBeVisible()
    await expect(grew(win)).toBeVisible()
    await grew(win).getByRole('button', { name: 'Refresh' }).click()
    await expect(win.locator('.structured-problem').filter({ hasText: 'unexpected data after the value' })).toBeVisible()
    await expect(win.locator('.banner')).toHaveCount(0)
    await settled(win)
  }
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a Markdown tab left before its first build comes back without the banner once it shows the whole file, and Copy takes all of it', async () => {
  const file = fixture('live-tail-left-early.md', '# One\n\nfirst\n')
  const l = await launch({ hooks: true, file: fixture('live-tail-left-early-other.txt', 'other\n') })
  const { win } = l
  const clipboard = await recordClipboard(l.app)
  const other = win.getByRole('tab', { name: 'live-tail-left-early-other.txt', exact: true }), back = win.getByRole('tab', { name: 'live-tail-left-early.md', exact: true })
  const rendered = win.locator('.md-scroller')
  await waitOpen(win)
  await holdReply(win, 'render', 'releaseRender', true)
  await (await l.app.browserWindow(win)).evaluate((w, path) => w.webContents.send('open-path', path), file)
  await win.waitForFunction(() => typeof (window as unknown as Record<string, unknown>).releaseRender === 'function')
  appendFileSync(file, '\nsecond\n')
  await expect(win.locator('.vl-row .text', { hasText: 'second' })).toBeVisible() // Raw, while the build is out
  await other.click()
  await expect(win.locator('.vl-row .text').first()).toHaveText('other')
  await win.evaluate(() => (window as unknown as Record<string, () => void>).releaseRender!())
  for (let visit = 0; visit < 2; visit++) {
    await back.click()
    await expect(rendered).toContainText('second')
    if (visit === 0) {
      await other.click()
      await expect(win.locator('.vl-row .text').first()).toHaveText('other')
    }
  }
  await settled(win)
  await rendered.click()
  await win.keyboard.press('ControlOrMeta+a')
  await win.keyboard.press('ControlOrMeta+c')
  await expect(win.locator('.md-copy-status')).toHaveText('Copied source text')
  expect((await clipboard()).at(-1)).toBe('# One\n\nfirst\n\nsecond\n')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test("Grid: a growth the memory budget can't hold says so, and Retry, once it can, says the file grew", async () => {
  const file = fixture('live-tail-grid-memory.csv', 'name,qty\nalpha,1\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const grid = win.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(grid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await settled(win)
  const { ledger } = await debugStats(win)
  await debugStats(win, { limit: ledger.used }) // no room: the extend is refused, and the document stays as it was
  appendFileSync(file, 'beta,2\n')
  await expect(win.locator('.banner')).toHaveText("Can't follow · memory budget is full · Retry")
  await debugStats(win, { limit: ledger.limit })
  await win.locator('.banner-button').click()
  await expect(win.locator('.banner')).toHaveText('File grew · Refresh')
  await expect(grid.getByRole('row').filter({ hasText: 'beta' })).toHaveCount(0)
  await grew(win).getByRole('button', { name: 'Refresh' }).click()
  await expect(grid.getByRole('row').filter({ hasText: 'beta' })).toBeVisible()
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a switch to Raw while a Refresh of Grid is out stays: the build lands under Raw, and Grid shows it', async () => {
  const file = fixture('live-tail-grid-switch.csv', 'name,qty\nalpha,1\nbeta,2\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const grid = win.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(grid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await settled(win)
  appendFileSync(file, 'gamma,3\n')
  await expect(grew(win)).toBeVisible()
  // The Refresh's build (the `fresh` one: the Grid asks `csvConfigure` for its counts too) is held until it is let through.
  await win.evaluate(() => {
    const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
    core.call = async (method, params) => {
      const reply = await call(method, params)
      if (method === 'csvConfigure' && (params as { fresh?: boolean }).fresh)
        await new Promise<void>((done) => { (window as unknown as Record<string, () => void>).releaseConfigure = done })
      return reply
    }
  })
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => win.evaluate(() => typeof (window as unknown as Record<string, unknown>).releaseConfigure)).toBe('function')
  await win.getByRole('tab', { name: 'Raw', exact: true }).click()
  await expect(win.locator('.raw-host')).toBeVisible()
  await win.evaluate(() => (window as unknown as Record<string, () => void>).releaseConfigure())
  // The build landed: the card has its first answer (only a Grid on screen asks for the counts after that).
  await expectInfo(win, /^(?!2 rows)[\d,]+ rows/)
  await win.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(win.getByRole('tab', { name: 'Raw', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(win.locator('.raw-host')).toBeVisible()
  await win.getByRole('tab', { name: 'Grid', exact: true }).click()
  await expect(grid.getByRole('row').filter({ hasText: 'gamma' })).toBeVisible()
  await expectInfo(win, /^3 rows/)
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Rendered Copy all after a Refresh copies the file it shows, the longer one', async () => {
  const file = fixture('live-tail-rendered-copy.md', '# One\n\nfirst\n')
  const l = await launch({ hooks: true, file })
  const { win } = l
  const clipboard = await recordClipboard(l.app)
  const rendered = win.locator('.md-scroller')
  await expect(rendered).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await settled(win)
  appendFileSync(file, '\nsecond\n')
  await expect(grew(win)).toBeVisible()
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(rendered).toContainText('second')
  await expect(win.locator('.banner')).toHaveCount(0)
  await settled(win)
  await rendered.click()
  await win.keyboard.press('ControlOrMeta+a')
  await expect(win.locator('.md-copy-status')).toHaveText('All source text selected · press Ctrl+C to copy')
  await win.keyboard.press('ControlOrMeta+c')
  await expect(win.locator('.md-copy-status')).toHaveText('Copied source text')
  expect((await clipboard()).at(-1)).toBe('# One\n\nfirst\n\nsecond\n')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Rendered charges a diagram once however often Refresh builds it again: after two, the share is a fresh open of the longer file', async () => {
  const file = fixture('live-tail-rendered-charge.md', '# Doc\n\n```mermaid\ngraph TD\n  A --> B\n```\n')
  // The Rendered share once the diagram is drawn: its allowance is granted before it draws, and the file has no other
  // extras (no code, math or images), so nothing is granted after.
  const charged = async (win: Page) => {
    await expect(win.locator('.md-diagram iframe')).toBeVisible({ timeout: 60_000 })
    await settled(win)
    return win.evaluate(() => (window as unknown as { typoseTest: TestHooks }).typoseTest.client.rendered!().reserved)
  }
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  const atOpen = await charged(win)
  for (const n of [1, 2]) {
    appendFileSync(file, `\nline ${n}\n`)
    await expect(grew(win)).toBeVisible()
    await win.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(win.locator('.md-scroller')).toContainText(`line ${n}`) // the new tree, on screen
  }
  const refreshed = await charged(win)
  expect(refreshed - atOpen, 'two paragraphs more, not the 16 MiB diagram allowance again').toBeLessThan(16 << 20)
  expect(l.pageErrors).toEqual([])
  await finish(l)
  const fresh = await launch({ hooks: true, file })
  await expect(fresh.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  expect(refreshed, 'a fresh open of the same file').toBe(await charged(fresh.win))
  await finish(fresh)
})

test('Rendered Refresh while code fences are still highlighting: the late give-backs of the replaced lens change nothing, and the share is a fresh open of the final file', async () => {
  const js = (n: number) => Array.from({ length: 150 }, (_, i) => `const v${n}_${i} = call(${i}, "s${i}", [${i}, ${i + 1}]) // c\n`).join('')
  const file = fixture('live-tail-rendered-inflight.md', '# Doc\n\n' + Array.from({ length: 60 }, (_, n) => '```js\n' + js(n) + '```\n\n').join(''))
  const lit = (win: Page) => win.locator('code[data-highlighted="1"]').count()
  const share = (win: Page) => win.evaluate(() => (window as unknown as { typoseTest: TestHooks }).typoseTest.client.rendered!().reserved)
  const allLit = async (win: Page) => {
    await expect.poll(() => lit(win), { timeout: 120_000 }).toBe(60)
    await settled(win)
    return share(win)
  }
  const l = await launch({ hooks: true, file })
  const { win } = l
  await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await expect.poll(() => lit(win)).toBeGreaterThan(0) // jobs have started, charged and are giving back as they finish
  appendFileSync(file, '\nline\n')
  await expect(grew(win)).toBeVisible()
  expect(await lit(win), 'some blocks are still waiting when Refresh is pressed').toBeLessThan(60)
  await win.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(win.locator('.md-scroller')).toContainText('line')
  const refreshed = await allLit(win)
  expect(l.pageErrors).toEqual([])
  await finish(l)
  const fresh = await launch({ hooks: true, file })
  await expect(fresh.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  expect(refreshed, 'a fresh open of the same file').toBe(await allLit(fresh.win))
  await finish(fresh)
})

test("a transcript recognised late never takes the view, whichever way the first build's done and the growth reach the page", async () => {
  const record = (type: string, uuid: string, parentUuid: string | null, content: unknown) =>
    JSON.stringify({ type, uuid, parentUuid, timestamp: '2026-11-29T10:00:00.000Z', message: { role: type, content } }) + '\n'
  const first = fixture('live-tail-late-open.jsonl', record('user', 'u0', null, 'Opened first'))
  const short = fixture('live-tail-late.jsonl', record('user', 'v0', null, 'Only question') + record('assistant', 'v1', 'v0', 'Only answer'))
  const l = await launch({ hooks: true, file: first })
  const { win } = l
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await settled(win)
  // The build of the two-record file answers as a slow index would, not done; every read of it after that waits for the
  // test, so no update has seen "done, and not a transcript" by the time the file has grown into one.
  await win.evaluate(() => {
    const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
    let builds = 0
    core.call = async (method, params) => {
      if (method !== 'structuredBuild') return call(method, params)
      if (++builds === 1) return { ...(await call(method, params) as object), done: false, status: 'indexing' }
      await new Promise<void>((done) => { (window as unknown as Record<string, () => void>).releaseBuild = done })
      return call(method, params)
    }
  })
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), short)
  await expect(win.locator('.card-name')).toHaveText('live-tail-late.jsonl')
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => win.evaluate(() => typeof (window as unknown as Record<string, unknown>).releaseBuild)).toBe('function')
  appendFileSync(short, record('user', 'v2', 'v1', 'A third record'))
  await expect(win.locator('.card-status')).toHaveText(/^3 lines/)
  await win.evaluate(() => (window as unknown as { releaseBuild: () => void }).releaseBuild())
  await expect(win.getByRole('tab', { name: 'Transcript', exact: true })).toBeEnabled()
  await settled(win)
  await expect(win.locator('[data-lens="rows"]')).toBeVisible()
  await expect(win.locator('[data-lens="transcript"]')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test("a file that is a transcript as opened keeps its Transcript when it grows before its graph is ready", async () => {
  const record = (n: number) => {
    const role = n % 2 ? 'assistant' : 'user'
    return JSON.stringify({ type: role, uuid: `m${n}`, parentUuid: n ? `m${n - 1}` : null, message: { role, content: `Turn ${n}` } }) + '\n'
  }
  const first = fixture('live-tail-ready-open.jsonl', record(0))
  const file = fixture('live-tail-ready.jsonl', Array.from({ length: 12 }, (_, n) => record(n)).join(''))
  const l = await launch({ hooks: true, file: first })
  const { win } = l
  await expect(win.locator('[data-lens="rows"]')).toBeVisible({ timeout: 30_000 })
  await settled(win)
  // The build of the file answers with its graph not ready, and every read after it waits for the test.
  await win.evaluate(() => {
    const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
    let builds = 0
    core.call = async (method, params) => {
      if (method !== 'structuredBuild') return call(method, params)
      if (++builds > 1) await new Promise<void>((done) => { (window as unknown as Record<string, () => void>).releaseBuild = done })
      let info = await call(method, params) as { transcript?: object }
      while (builds === 1 && !info.transcript) info = await call(method, params) as { transcript?: object } // recognised as opened
      return builds === 1 ? { ...info, done: false, status: 'indexing', transcript: info.transcript && { ...info.transcript, ready: false } } : info
    }
  })
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), file)
  await expect(win.locator('.card-name')).toHaveText('live-tail-ready.jsonl')
  await expect.poll(() => win.evaluate(() => typeof (window as unknown as Record<string, unknown>).releaseBuild)).toBe('function')
  appendFileSync(file, record(12))
  await expect(win.locator('.card-status')).toHaveText(/^13 lines/)
  await win.evaluate(() => (window as unknown as { releaseBuild: () => void }).releaseBuild())
  const transcript = win.locator('[data-lens="transcript"]')
  await expect(transcript.getByText('Turn 12', { exact: true })).toBeAttached({ timeout: 30_000 })
  await expect(win.locator('[data-lens="rows"]')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})
