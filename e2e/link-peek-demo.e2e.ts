// Focused local-link preview workflow. The hooks test checks native document reuse;
// the packaged test confirms the visible preview ships without test hooks.
import { expect, type ElementHandle, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { axe, cleanups, debugStats, finish, fixture, FIXTURES, launch, test, waitIndexed, waitRendered } from './app'
import { closeCleanly, launchPackaged } from './packaged'

function makeLinkFixtures(sourceName: string, destinationName: string): { source: string; destination: string } {
  const anchor = 'Source place remains visible'
  const paragraphs = Array.from({ length: 24 }, (_, i) => `Source paragraph ${i + 1}.`)
  paragraphs.push(anchor)
  const source = fixture(sourceName, `# Peek source\n\n${paragraphs.join('\n\n')}\n\n[Preview destination](${destinationName})\n`)
  const destination = fixture(destinationName, '# Peek destination B\n\nLocal preview content.\n')
  return { source, destination }
}

interface SourceSnapshot {
  card: ElementHandle<HTMLElement>
  scroller: ElementHandle<HTMLElement>
  anchor: ElementHandle<HTMLElement>
  id: string | null
  generation: string | null
  scrollTop: number
}

async function captureSource(card: Locator): Promise<SourceSnapshot> {
  const cardHandle = await card.elementHandle() as ElementHandle<HTMLElement> | null
  const scroller = card.locator('.md-scroller')
  const scrollerHandle = await scroller.elementHandle() as ElementHandle<HTMLElement> | null
  const anchorHandle = await card.getByText('Source place remains visible', { exact: true }).elementHandle() as ElementHandle<HTMLElement> | null
  if (!cardHandle || !scrollerHandle || !anchorHandle) throw new Error('Source Markdown DOM is not mounted')
  return {
    card: cardHandle,
    scroller: scrollerHandle,
    anchor: anchorHandle,
    id: await card.getAttribute('data-card'),
    generation: await card.locator('.rendered-host').getAttribute('data-gen'),
    scrollTop: await scroller.evaluate(element => element.scrollTop)
  }
}

async function expectSourceStable(card: Locator, source: SourceSnapshot): Promise<void> {
  await expect(card).toHaveAttribute('data-card', source.id!)
  await expect(card.locator('.rendered-host')).toHaveAttribute('data-gen', source.generation!)
  expect(await source.card.evaluate(element => element.isConnected)).toBe(true)
  expect(await source.scroller.evaluate(element => element.isConnected && element.scrollTop)).toBe(source.scrollTop)
  expect(await source.anchor.evaluate(element => element.isConnected)).toBe(true)
}

async function openPreview(page: Page, card: Locator): Promise<{ dialog: Locator; link: Locator; source: SourceSnapshot }> {
  const link = card.getByRole('link', { name: 'Preview destination', exact: true })
  await link.scrollIntoViewIfNeeded()
  const source = await captureSource(card)
  await link.click()
  const dialog = page.getByRole('dialog', { name: 'Link preview', exact: true })
  await expect(dialog).toBeVisible()
  return { dialog, link, source }
}

async function closeHooks(live: Awaited<ReturnType<typeof launch>>): Promise<void> {
  const exit = await finish(live)
  expect(exit).toEqual({ code: 0, signal: null })
  expect(live.pageErrors).toEqual([])
}

test('local-link preview closes with button, Escape, or Ctrl+W and transfers its native document when promoted', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const { source: sourcePath } = makeLinkFixtures('peek-source-hooks.md', 'peek-destination-hooks.md')
  const live = await launch({ hooks: true, file: sourcePath })
  const { win } = live
  await waitIndexed(win)
  const card = win.locator('.reader-card').first()
  await card.getByRole('tab', { name: 'Rendered', exact: true }).click()
  await waitRendered(card)
  const anchor = card.getByText('Source place remains visible', { exact: true })
  const originalIds = Object.keys((await debugStats(win)).charges).sort()
  expect(originalIds).toHaveLength(1)

  let { dialog, link, source: sourceState } = await openPreview(win, card)
  await expect(dialog.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  await waitRendered(dialog)
  expect(await axe(win)).toEqual([])
  await expectSourceStable(card, sourceState)
  let previewIds = Object.keys((await debugStats(win)).charges).sort()
  expect(previewIds).toHaveLength(2)
  expect(previewIds).toContain(originalIds[0])
  await dialog.getByRole('button', { name: 'Close preview', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expectSourceStable(card, sourceState)
  await expect.poll(async () => Object.keys((await debugStats(win)).charges).sort()).toEqual(originalIds)

  const escapePreview = await openPreview(win, card)
  dialog = escapePreview.dialog
  link = escapePreview.link
  sourceState = escapePreview.source
  await expect(dialog.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  await waitRendered(dialog)
  await expectSourceStable(card, sourceState)
  await win.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeFocused()
  await expectSourceStable(card, sourceState)
  await expect.poll(async () => Object.keys((await debugStats(win)).charges).sort()).toEqual(originalIds)

  const shortcutPreview = await openPreview(win, card)
  dialog = shortcutPreview.dialog
  link = shortcutPreview.link
  sourceState = shortcutPreview.source
  await expect(dialog.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  await waitRendered(dialog)
  await expectSourceStable(card, sourceState)
  await win.keyboard.press('ControlOrMeta+W')
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeFocused()
  await expectSourceStable(card, sourceState)
  await expect.poll(async () => Object.keys((await debugStats(win)).charges).sort()).toEqual(originalIds)

  const tabPreview = await openPreview(win, card)
  dialog = tabPreview.dialog
  sourceState = tabPreview.source
  await expect(dialog.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  await waitRendered(dialog)
  await expectSourceStable(card, sourceState)
  previewIds = Object.keys((await debugStats(win)).charges).sort()
  expect(previewIds).toHaveLength(2)
  expect(previewIds).toContain(originalIds[0])
  await dialog.getByRole('button', { name: 'Open as tab', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(card.locator('.card-name')).toHaveText('peek-destination-hooks.md')
  await waitRendered(card)
  const promotedIds = Object.keys((await debugStats(win)).charges).sort()
  expect(promotedIds).toEqual(previewIds)

  const sourceTab = card.getByRole('tab', { name: /peek-source-hooks\.md/ })
  await expect(sourceTab).toBeVisible()
  await sourceTab.click()
  await expect(card.locator('.card-name')).toHaveText('peek-source-hooks.md')
  await expect(anchor).toBeInViewport()
  expect(Object.keys((await debugStats(win)).charges).sort()).toEqual(promotedIds)

  const sidePreview = await openPreview(win, card)
  dialog = sidePreview.dialog
  link = sidePreview.link
  sourceState = sidePreview.source
  await expect(dialog.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  await waitRendered(dialog)
  await expectSourceStable(card, sourceState)
  const beforeSide = Object.keys((await debugStats(win)).charges).sort()
  await dialog.getByRole('button', { name: 'Open to side', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const right = win.getByRole('region', { name: 'Reader card 2', exact: true })
  await expect(right.locator('.card-name')).toHaveText('peek-destination-hooks.md')
  await waitRendered(right)
  await expectSourceStable(card, sourceState)
  expect(Object.keys((await debugStats(win)).charges).sort()).toEqual(beforeSide)
  await right.getByRole('button', { name: 'Close card', exact: true }).click()
  await expect(win.locator('.reader-card')).toHaveCount(1)
  await expectSourceStable(card, sourceState)
  await closeHooks(live)
})

test('a link opened to the side, or a preview opened to the side, into a card showing Start takes Start’s place', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const { source: sourcePath } = makeLinkFixtures('start-side-source.md', 'start-side-destination.md')
  const live = await launch({ hooks: true, file: sourcePath })
  const { win } = live
  const left = win.getByRole('region', { name: 'Reader card 1', exact: true })
  const right = win.getByRole('region', { name: 'Reader card 2', exact: true })
  await waitRendered(left)
  await win.keyboard.press('ControlOrMeta+\\') // a second card, with the source, focused
  await expect(right).toHaveAttribute('data-focused', 'true')
  await waitRendered(right)
  const startOnRight = async () => {
    await right.locator('.file-tab').first().click() // focus the right card; Start opens in the focused card
    await win.getByRole('button', { name: 'Start page', exact: true }).click()
    await expect(right.locator('.start-card-panel')).toBeVisible()
  }
  const link = left.getByRole('link', { name: 'Preview destination', exact: true })
  // Shift+click opens the link in the card beside: the file shows there, in Start's place.
  await startOnRight()
  await link.scrollIntoViewIfNeeded()
  await link.click({ modifiers: ['Shift'] })
  await expect(right.locator('.start-card-panel')).toHaveCount(0)
  await expect(right.locator('.file-tab-name')).toHaveText(['start-side-source.md', 'start-side-destination.md'])
  await expect(right.locator('.file-card-panel')).toBeVisible()
  await expect(right.getByRole('heading', { name: 'Peek destination B', exact: true })).toBeVisible()
  // So does a preview promoted to the side.
  await startOnRight()
  await link.click()
  const dialog = win.getByRole('dialog', { name: 'Link preview', exact: true })
  await expect(dialog).toBeVisible()
  await waitRendered(dialog)
  await dialog.getByRole('button', { name: 'Open to side', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(right.locator('.start-card-panel')).toHaveCount(0)
  await expect(right.locator('.file-pill[data-selected] .file-tab-name')).toHaveText('start-side-destination.md')
  await expect(right.locator('.file-card-panel')).toBeVisible()
  await closeHooks(live)
})

test('production package opens a relative tasks.csv as a Grid peek and to the side', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const directory = mkdtempSync(join(FIXTURES, 'csv-link-peek-'))
  const source = join(directory, 'source.md')
  writeFileSync(source, `# Peek source\n\nSource place remains visible\n\n[Preview destination](tasks.csv)\n`)
  writeFileSync(join(directory, 'tasks.csv'), 'id,title\r\n001,Write the brief\r\n002,Review the draft\r\n')
  const live = await launchPackaged({ cdp: true, file: source })
  const rm = async () => { cleanups.delete(rm); rmSync(directory, { recursive: true, force: true }) }
  cleanups.add(rm) // after the launch's own cleanup, which closes the app first
  const win = live.page!
  const rendererErrors: string[] = []
  let rendererCrashed = false
  win.on('pageerror', error => rendererErrors.push(error.message))
  win.on('console', message => { if (message.type() === 'error') rendererErrors.push(message.text()) })
  win.on('crash', () => { rendererCrashed = true })
  const card = win.locator('.reader-card').first()
  await waitRendered(card)
  const { dialog, link, source: sourceSnapshot } = await openPreview(win, card)
  const previewGrid = dialog.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(previewGrid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(previewGrid.getByRole('gridcell').filter({ hasText: 'Write the brief' })).toBeVisible()
  await expectSourceStable(card, sourceSnapshot)
  await dialog.getByRole('button', { name: 'Open to side', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const right = win.locator('.reader-card').nth(1)
  await expect(right.locator('.card-name')).toHaveText('tasks.csv')
  await right.getByRole('tab', { name: 'Grid', exact: true }).click()
  const rightGrid = right.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(rightGrid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(rightGrid.getByRole('gridcell').filter({ hasText: 'Write the brief' })).toBeVisible()
  await expectSourceStable(card, sourceSnapshot)
  await win.screenshot({ path: test.info().outputPath('csv-grid-link-peek-side.png') })
  await right.getByRole('button', { name: 'Close card', exact: true }).click()
  await expect(win.locator('.reader-card')).toHaveCount(1)
  await expect(card.locator('.card-name')).toHaveText('source.md')
  await expectSourceStable(card, sourceSnapshot)

  // Reusing the open Markdown document through a modifier-click promotes its relative CSV into a tab.
  // This used to throw in React Aria's Document collection and leave the window blank.
  await link.click({ modifiers: ['ControlOrMeta'] })
  await expect(card.locator('.card-name')).toHaveText('tasks.csv')
  const tabGrid = card.getByRole('grid', { name: 'CSV grid', exact: true })
  await expect(tabGrid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(tabGrid.getByRole('gridcell').filter({ hasText: 'Write the brief' })).toBeVisible()
  expect(rendererErrors).toEqual([])
  expect(rendererCrashed).toBe(false)
  await closeCleanly(live)
})
