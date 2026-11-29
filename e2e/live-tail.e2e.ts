// Live tail (Z95, brief §7.9 "File still being written"): Raw shows the lines another program appends, without a
// Reload. Nothing is read between an append and the refresh that finds it: until the after-check tolerates growth, a
// page read then still freezes the document. So each append waits for the reads before it to end, and nothing scrolls.
import { type Page, expect } from '@playwright/test'
import { appendFileSync } from 'node:fs'
import { debugStats, finish, fixture, launch, test, visibleRows, waitIndexed, waitOpen } from './app'

/** What the card's status said at each change from here on, with " +bar" while the progress line showed. */
async function watchStatus(win: Page): Promise<() => Promise<string[]>> {
  await win.evaluate(() => {
    const card = document.querySelector('.reader-card')!, seen: string[] = []
    Object.assign(window, { statuses: seen })
    new MutationObserver(() => seen.push((card.querySelector('.card-status')?.textContent ?? '') + (card.querySelector('.progress-line') ? ' +bar' : '')))
      .observe(card, { childList: true, characterData: true, subtree: true })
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
  await expect(win.locator('.card-status')).toHaveText('4 lines · UTF-8')
  expect((await statuses()).filter((s) => !/^[2-4] lines · UTF-8$/.test(s))).toEqual([]) // no "Indexing…", no bar
  await expect(win.locator('.vl-scroller')).toBeFocused()
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await expect(win.locator('.banner')).toHaveCount(0)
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
  await expect(win.locator('.card-status')).toHaveText('501 lines · UTF-8')
  expect((await visibleRows(win))[0]).toEqual({ line: 1, text: 'line 1' })

  // To the end (a scroll, not a key, so nothing else moves it), and the reads there end before the next append.
  await win.locator('.vl-scroller').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect.poll(async () => (await visibleRows(win)).at(-1)).toEqual({ line: 501, text: 'line 501' })
  await settled(win)
  appendFileSync(file, line(502) + line(503))
  await expect.poll(async () => (await visibleRows(win)).at(-1)).toEqual({ line: 503, text: 'line 503' })
  await expect(win.locator('.card-status')).toHaveText('503 lines · UTF-8')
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
  await expect(win.locator('.card-status')).toHaveText('1 line · UTF-8')
  await debugStats(win, { limit: ledger.limit })
  await win.locator('.banner-button').click()
  await expect(win.locator('.banner')).toHaveCount(0)
  await expect.poll(async () => (await visibleRows(win)).map((r) => r.text)).toEqual(['one', 'two'])
  await expect(win.locator('.card-status')).toHaveText('2 lines · UTF-8')
  await expect(win.locator('.vl-scroller')).toBeFocused() // the button went with the banner
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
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
  await expect(win.locator('.card-status')).toHaveText('2 lines · 2 parsed · 0 failed · 0 blank')
  await settled(win)

  // The last line is cut off inside a string: counted as failed, for now.
  const half = record(4, 'record 4, written in two parts')
  appendFileSync(file, `${record(3)}\n${half.slice(0, 30)}`)
  await expect(row(2).locator('.text')).toHaveText('record 3')
  await expect(win.locator('.card-status')).toHaveText('4 lines · 3 parsed · 1 failed · 0 blank')
  await expect(row(3).locator('.jsonl-row')).toHaveClass(/structured-problem/)
  await settled(win)
  appendFileSync(file, `${half.slice(30)}\n`)
  await expect(row(3).locator('.text')).toHaveText('record 4, written in two parts')
  await expect(win.locator('.card-status')).toHaveText('4 lines · 4 parsed · 0 failed · 0 blank')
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
  await expect(win.locator('.card-status')).toHaveText('300 lines · 300 parsed · 0 failed · 0 blank')
  await settled(win)

  appendFileSync(file, record(301))
  await expect(win.locator('.card-status')).toHaveText('301 lines · 301 parsed · 0 failed · 0 blank')
  await expect(row(0)).toBeInViewport()

  // To the end (a scroll, not a key, so nothing else moves it), and the reads there end before the next append.
  await rows.locator('.structured-view').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(row(300).locator('.text')).toHaveText('record 301')
  await settled(win)
  appendFileSync(file, record(302) + record(303))
  await expect(row(302).locator('.text')).toHaveText('record 303')
  await expect(row(302)).toBeInViewport()
  await expect(win.locator('.card-status')).toHaveText('303 lines · 303 parsed · 0 failed · 0 blank')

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
