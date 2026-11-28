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
