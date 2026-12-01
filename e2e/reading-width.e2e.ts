// The Width slider (brief §5.2): Rendered's column follows it as it moves, the setting is saved once the move ends and
// survives a relaunch, and Settings shows it. Raw caps wrapped text at the same width, centred, and wraps again on a
// change as on a resize; with Wrap lines off there is no slider.
import { expect, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { axe, finish, fixture, launch, runCommand, test, waitIndexed, waitOpen } from './app'

const slider = (win: Page) => win.getByRole('slider', { name: 'Width' })

test('the Width slider moves the reading column as it slides, saves once the slide ends, and the width survives a relaunch', async () => {
  const source = ['# Reading width', '', ...Array.from({ length: 4 }, (_, i) => [`## Part ${i + 1}`, '', 'Invented words for a column that wraps at any width. '.repeat(12), '']).flat()].join('\n')
  const live = await launch({ file: fixture('reading-width.md', source) })
  await live.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900))
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  const column = live.win.locator('.md-column')
  const measure = () => column.evaluate(el => Number.parseFloat(getComputedStyle(el).maxWidth))
  await expect(slider(live.win)).toHaveValue('70')
  const at70 = await measure()
  expect(await axe(live.win)).toEqual([])

  // A drag: the column follows before the button is up, and nothing is written until it is.
  const config = join(live.userData, 'config.toml')
  const box = (await slider(live.win).boundingBox())!
  const x = (value: number) => box.x + 5 + (box.width - 10) * (value - 40) / 160 // the thumb's centre at `value`
  await live.win.mouse.move(x(70), box.y + box.height / 2)
  await live.win.mouse.down()
  await live.win.mouse.move(x(100), box.y + box.height / 2, { steps: 6 })
  await expect.poll(measure).toBeGreaterThan(at70 * 1.2)
  expect(existsSync(config) ? readFileSync(config, 'utf8') : '').not.toContain('reading_width')
  await live.win.mouse.up()
  await expect.poll(() => existsSync(config) ? readFileSync(config, 'utf8') : '').toMatch(/reading_width = \d+/)
  const saved = Number(await slider(live.win).inputValue())
  expect(readFileSync(config, 'utf8')).toContain(`reading_width = ${saved}`)
  expect(saved).toBeGreaterThan(84)
  expect(Math.abs(await measure() - at70 * saved / 70)).toBeLessThan(1)
  expect(live.pageErrors).toEqual([])
  expect(await finish(live, true)).toEqual({ code: 0, signal: null })

  const again = await launch({ userData: live.userData })
  await expect(again.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(slider(again.win)).toHaveValue(String(saved))
  expect(Math.abs(await again.win.locator('.md-column').evaluate(el => Number.parseFloat(getComputedStyle(el).maxWidth)) - at70 * saved / 70)).toBeLessThan(1)
  // Settings lists the same value, beside the other sizes.
  await runCommand(again.win, 'Settings')
  await expect(again.win.getByRole('spinbutton', { name: 'Reading width' })).toHaveValue(String(saved))
  expect(again.pageErrors).toEqual([])
  await finish(again)
})

test('Raw caps wrapped text at the reading width, centred, wraps again when it changes, and shows no slider unwrapped', async () => {
  // Ten-character words, so a row breaks at exactly the width it's given.
  const words = 'wrapwords '.repeat(33)
  const text = Array.from({ length: 1500 }, (_, i) => `${String(i + 1).padStart(9, '0')} ${words}`).join('\n') + 'THE END\n'
  const live = await launch({ file: fixture('reading-width.txt', text) })
  const { win } = live
  await live.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900))
  await waitOpen(win)
  await waitIndexed(win)
  await expect(slider(win)).toBeHidden() // Wrap lines is off: no cap, no slider
  await runCommand(win, 'Wrap lines')
  await expect(win.locator('html')).toHaveAttribute('data-wrap-lines', 'true')
  await expect(slider(win)).toBeVisible()
  await expect(slider(win)).toHaveValue('70')

  /** The longest text a mounted row shows, and the gaps either side of the rows: the gutter's left, and what's right
   *  of the widest row, its text, its end padding and a ↪. */
  const layout = () => win.locator('.vl-scroller').evaluate(el => {
    const box = el.getBoundingClientRect()
    const rows = [...el.querySelectorAll<HTMLElement>('.vl-row')].filter(row => row.querySelector('.text'))
    const longest = Math.max(...rows.map(row => row.querySelector('.text')!.textContent!.length))
    const text = rows[0].querySelector('.text')!, range = document.createRange()
    range.selectNodeContents(text)
    const advance = range.getBoundingClientRect().width / text.textContent!.length
    const left = rows[0].querySelector('.gutter')!.getBoundingClientRect().left - box.left
    const right = box.left + el.clientWidth - (text.getBoundingClientRect().left + longest * advance + 12 + advance)
    return { longest, left: Math.round(left), right: Math.round(right) }
  })
  await expect.poll(async () => (await layout()).longest).toBe(70)
  const capped = await layout()
  expect(capped.left).toBeGreaterThan(100)
  expect(Math.abs(capped.left - capped.right)).toBeLessThanOrEqual(2)
  expect(await axe(win)).toEqual([])

  // Narrower: every row wraps again, and the end of the document is still reachable at its new length. A wrapped line's
  // rows are counted once it's mounted, so a jump to the end can find more rows there and take another.
  await slider(win).fill('40')
  await expect.poll(async () => (await layout()).longest).toBe(40)
  await win.locator('.vl-scroller').focus()
  await expect(async () => {
    await win.keyboard.press('Control+End')
    await expect(win.locator('.vl-row .text', { hasText: 'THE END' })).toBeInViewport({ timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
  const last = await win.locator('.vl-row[data-line="1499"]').evaluateAll(rows => rows.sort((a, b) => Number((a as HTMLElement).dataset.sub) - Number((b as HTMLElement).dataset.sub))
    .map(row => row.querySelector('.text')?.textContent ?? ''))
  expect(last.join('')).toBe(`000001500 ${words}THE END`)
  expect(last.every(row => row.length <= 40)).toBe(true)

  // Off: rows as wide as their text, and no slider.
  await runCommand(win, 'Wrap lines')
  await expect(win.locator('html')).toHaveAttribute('data-wrap-lines', 'false')
  await expect(slider(win)).toBeHidden()
  await expect.poll(async () => (await layout()).longest).toBeGreaterThan(200)
  expect(live.pageErrors).toEqual([])
  await finish(live)
})
