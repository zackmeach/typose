// A source copy reads its bytes, then asks the core to verify the range before it writes the clipboard. A file rewritten
// longer counts as growth until the extend re-reads its old end, so a verification that came first used to pass, and the
// copy succeeded over a file that no longer held those bytes. Both lenses must refuse it, and still copy a plain append.
// Order is the test's: the page's own refresh asks are held, and the copy's first read reply is held while the file is
// written, so the identity check of that read saw the old file and no extend was started by it.
import { type Page, expect } from '@playwright/test'
import { appendFileSync, writeFileSync } from 'node:fs'
import { holdReply, fixture, launch, recordClipboard, test, waitIndexed, waitOpen } from './app'

const holdAsks = (win: Page) => win.evaluate(() => {
  const core = (window as unknown as { typoseTest: { core: { call(m: string, p: object): Promise<unknown> } } }).typoseTest.core
  const call = core.call.bind(core)
  core.call = async (m, params) => { if (m === 'refresh') await new Promise<never>(() => {}); return call(m, params) }
})

const source = '# Title\n\nFirst paragraph with a word.\n\nSecond paragraph stays.\n'
const longer = source.replace('word', 'much longer word')
const appended = source + '\nA paragraph written later.\n'

for (const lens of ['Rendered', 'Raw'] as const) for (const [name, content, copies] of [['rewrite', longer, false], ['append', appended, true]] as const) {
  test(`${lens} copy over a file ${name === 'rewrite' ? 'rewritten longer' : 'that only grew'} before its verification ${copies ? 'still copies' : 'is refused'}`, async () => {
    const file = fixture(`copy-after-${name}-${lens}.${lens === 'Raw' ? 'txt' : 'md'}`, source)
    const live = await launch({ file, hooks: true })
    const clipboard = await recordClipboard(live.app)
    const card = live.win.getByRole('region', { name: 'Reader card 1' })
    if (lens === 'Raw') { await waitOpen(live.win); await waitIndexed(live.win) }
    else await expect(card.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
    await holdAsks(live.win)
    await holdReply(live.win, 'sourceBytes', 'releaseRead', true)
    const scroller = card.locator(lens === 'Raw' ? '.vl-scroller' : '.md-scroller')
    await scroller.click()
    if (lens === 'Raw') await live.win.keyboard.press('ControlOrMeta+a')
    else await card.locator('.md-column p').first().evaluate(paragraph => {
      const nodes = [...paragraph.querySelectorAll('[data-source-map]')]
      const range = document.createRange()
      range.setStart(nodes[0].firstChild!, 0); range.setEnd(nodes.at(-1)!.lastChild!, nodes.at(-1)!.lastChild!.textContent!.length)
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    })
    await live.win.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => live.win.evaluate(() => typeof (window as unknown as { releaseRead?: unknown }).releaseRead)).toBe('function')
    if (copies) appendFileSync(file, content.slice(source.length)); else writeFileSync(file, content)
    await live.win.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead())
    if (copies) {
      await expect(card.getByRole('status').filter({ hasText: 'Copied source text' })).toBeVisible()
      await expect.poll(async () => (await clipboard()).at(-1)).toBe(lens === 'Raw' ? source : 'First paragraph with a word.')
    } else {
      await expect(card.getByRole('status').filter({ hasText: /Copy (failed|refused)/ })).toBeVisible()
      await expect(card.getByRole('status').filter({ hasText: 'Copied source text' })).toHaveCount(0)
      expect(await clipboard()).toEqual([])
    }
    expect(live.pageErrors).toEqual([])
  })
}

// The extend re-reads only the old last chunk, then empties the cache. The verification passed from the cache before it
// ran, so a rewrite in an early chunk the copy had cached still copied bytes the file no longer held: it checks again
// from disk, against the hashes the copy's own read recorded.
test('Raw copy of a line in chunk 0 of a multi-chunk file rewritten longer there is refused', async () => {
  const row = (n: number) => { const s = `line ${String(n).padStart(7, '0')} `; return s + 'x'.repeat(63 - s.length) + '\n' } // 64 bytes
  const big = Array.from({ length: 57344 }, (_, n) => row(n)).join('') // 3.5 MiB: chunks 0 to 3, the last one short
  const file = fixture('copy-after-rewrite-chunks.txt', big)
  const live = await launch({ file, hooks: true })
  const clipboard = await recordClipboard(live.app)
  const card = live.win.getByRole('region', { name: 'Reader card 1' })
  await waitOpen(live.win); await waitIndexed(live.win)
  await holdAsks(live.win)
  await holdReply(live.win, 'sourceBytes', 'releaseRead', true)
  await card.locator('.vl-scroller').click()
  // The rows can be drawn again after the index settles, which detaches a selection: select and copy until the read is held.
  await expect.poll(async () => {
    await card.locator('.vl-row .text').first().evaluate(span => {
      const node = span.firstChild!, range = document.createRange()
      range.setStart(node, 0); range.setEnd(node, node.textContent!.length)
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    })
    await live.win.keyboard.press('ControlOrMeta+c')
    await live.win.waitForTimeout(300)
    return live.win.evaluate(() => typeof (window as unknown as { releaseRead?: unknown }).releaseRead)
  }, { timeout: 15_000 }).toBe('function')
  writeFileSync(file, 'LINE' + big.slice(4) + 'appended later\n')
  await live.win.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead())
  await expect(card.getByRole('status').filter({ hasText: /Copy (failed|refused)/ })).toBeVisible()
  await expect(card.getByRole('status').filter({ hasText: 'Copied source text' })).toHaveCount(0)
  expect(await clipboard()).toEqual([])
  expect(live.pageErrors).toEqual([])
})
