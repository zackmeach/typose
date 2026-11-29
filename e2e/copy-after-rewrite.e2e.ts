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
