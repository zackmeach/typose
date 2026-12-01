// Rendered's right-click menu (brief §5.2): on a shown image, a Mermaid diagram and a formula, by mouse and keyboard.
// Copies of an image are recorded in the page and text copies in main, never on the system clipboard; saves go to a
// folder the test makes, through the test-hooks build's recorded dialog (TYPOSE_TEST_SAVE=record), never a real one.
import { type ElectronApplication, type Page, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { axe, expectReleasedDocuments, finish, fixture, launch, recordClipboard, test, waitRendered } from './app'
import { imagePng } from './image-fixtures'

const SAVE = { TYPOSE_TEST_SAVE: 'record' }
const TEX = String.raw`x^2 + \frac{a}{b}`
const MERMAID = 'flowchart LR\n  A[Source] --> B[Reader]\n'
const PIXEL = imagePng(24, 12)

/** Image copies, recorded in the page: each item's types, and its PNG's signature, SHA-256 and decoded size. */
async function imageCopies(win: Page): Promise<() => Promise<{ types: string[]; head: number[]; sha256: string; width: number; height: number }[]>> {
  await win.evaluate(() => {
    const state = window as unknown as { pasted: unknown[] }
    state.pasted = []
    navigator.clipboard.write = async (items: ClipboardItem[]) => {
      const blob = await items[0].getType('image/png')
      const bitmap = await createImageBitmap(blob)
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
      state.pasted.push({ types: [...items[0].types], head: [...new Uint8Array(await blob.slice(0, 8).arrayBuffer())],
        sha256: [...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), width: bitmap.width, height: bitmap.height })
    }
  })
  return () => win.evaluate(() => (window as unknown as { pasted: never[] }).pasted)
}

/** The recorded dialog's answer from now on: a path to save to, or a cancel. Returns the names it was asked with. */
async function answerSave(app: ElectronApplication, path: string | null): Promise<() => Promise<string[]>> {
  await app.evaluate((_electron, path) => { (globalThis as { typoseSavePath?: string | null }).typoseSavePath = path }, path)
  return () => app.evaluate(() => (globalThis as { typoseSaveNames?: string[] }).typoseSaveNames ?? [])
}

const menu = (win: Page) => win.getByRole('menu')
const item = (win: Page, name: string) => win.getByRole('menuitem', { name, exact: true })
const items = (win: Page) => menu(win).getByRole('menuitem').allTextContents()
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

test('Rendered menus on an embedded image, a diagram and a formula copy, save and say nothing elsewhere', async () => {
  const file = fixture('rendered-menu.md', ['# Menus', '', `![Pixel](data:image/png;base64,${PIXEL.toString('base64')})`, '',
    '![Remote](https://example.invalid/remote.png)', '', '```mermaid', MERMAID + '```', '', `Inline $${TEX}$ in a line.`, '', 'Plain text.', ''].join('\n'))
  const folder = mkdtempSync(join(tmpdir(), 'typose-save-'))
  const l = await launch({ file, hooks: true, env: SAVE })
  const { app, win } = l
  await waitRendered(win)
  const image = win.getByRole('img', { name: 'Pixel', exact: true })
  const diagram = win.getByRole('img', { name: 'Mermaid diagram', exact: true })
  await expect(image).toHaveAttribute('src', /^blob:/)
  await expect(diagram.locator('iframe')).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  await expect(win.locator('.tp-math .katex')).toHaveCount(1, { timeout: 30_000 })
  const copied = await recordClipboard(app)
  const pasted = await imageCopies(win)

  // An embedded image has no path.
  await image.click({ button: 'right' })
  await expect(menu(win)).toHaveAccessibleName('Image actions')
  expect(await items(win)).toEqual(['Copy image', 'Save image as…'])
  await expect(item(win, 'Copy image')).toBeFocused()
  expect(await axe(win)).toEqual([])
  await item(win, 'Copy image').click()
  await expect(menu(win)).toHaveCount(0)
  await expect.poll(pasted).toEqual([{ types: ['image/png'], head: PNG, sha256: expect.any(String), width: 24, height: 12 }])

  // Save writes exactly that PNG where the dialog answered, once; a cancel writes nothing and says nothing.
  const saved = join(folder, 'pixel.png')
  const names = await answerSave(app, saved)
  await image.click({ button: 'right' })
  await item(win, 'Save image as…').click()
  await expect.poll(() => existsSync(saved)).toBe(true)
  expect(sha256(readFileSync(saved))).toBe((await pasted())[0].sha256)
  expect(await names()).toEqual(['Pixel.png'])
  await answerSave(app, null)
  await image.click({ button: 'right' })
  await item(win, 'Save image as…').click()
  await expect.poll(names).toEqual(['Pixel.png', 'Pixel.png'])
  expect(readdirSync(folder)).toEqual(['pixel.png'])
  await expect(win.locator('.reader-card .banner[role="status"]')).toHaveCount(0)

  // By keyboard: Shift+F10 and the Menu key on the focused image; arrows move, Escape closes back to it.
  await image.focus()
  await win.keyboard.press('Shift+F10')
  await expect(item(win, 'Copy image')).toBeFocused()
  await win.keyboard.press('ArrowDown')
  await expect(item(win, 'Save image as…')).toBeFocused()
  await win.keyboard.press('ArrowDown')
  await expect(item(win, 'Copy image')).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(menu(win)).toHaveCount(0)
  await expect(image).toBeFocused()
  await win.keyboard.press('ContextMenu')
  await expect(item(win, 'Copy image')).toBeFocused()
  await win.keyboard.press('Enter')
  await expect.poll(async () => (await pasted()).length).toBe(2)
  // Tab closes it back to the image too. F10 takes the focus to the menu bar, which closes it there.
  await expect(image).toBeFocused()
  await win.keyboard.press('Shift+F10')
  await win.keyboard.press('Tab')
  await expect(menu(win)).toHaveCount(0)
  await expect(image).toBeFocused()
  if (process.platform !== 'darwin') {
    await win.keyboard.press('Shift+F10')
    await expect(item(win, 'Copy image')).toBeFocused()
    await win.keyboard.press('F10')
    await expect(win.getByRole('menubar').getByRole('menuitem', { name: 'File', exact: true })).toBeFocused()
    await expect(win.locator('.md-context-menu')).toHaveCount(0)
    expect(await axe(win)).toEqual([])
  }

  // The diagram: its PNG at twice its laid-out size, its source, and Save.
  await diagram.click({ button: 'right' })
  await expect(menu(win)).toHaveAccessibleName('Diagram actions')
  expect(await items(win)).toEqual(['Copy as image', 'Copy source', 'Save as image…'])
  expect(await axe(win)).toEqual([])
  await item(win, 'Copy source').click()
  await expect.poll(async () => (await copied()).at(-1)).toBe(MERMAID)
  const size = await diagram.locator('iframe').evaluate(frame => {
    const [, , w, h] = atob(frame.getAttribute('src')!.split(',')[1]).match(/viewBox="([^"]+)"/)![1].split(/\s+/).map(Number)
    return { width: Math.ceil(2 * w), height: Math.ceil(2 * h) }
  })
  await diagram.click({ button: 'right' })
  await item(win, 'Copy as image').click()
  await expect.poll(async () => (await pasted()).length).toBe(3)
  expect((await pasted())[2]).toMatchObject({ types: ['image/png'], head: PNG, ...size })
  const drawing = join(folder, 'diagram.png')
  await answerSave(app, drawing)
  await diagram.focus()
  await win.keyboard.press('Shift+F10')
  await expect(item(win, 'Copy as image')).toBeFocused()
  await win.keyboard.press('End')
  await expect(item(win, 'Save as image…')).toBeFocused()
  await win.keyboard.press('Enter')
  await expect.poll(() => existsSync(drawing)).toBe(true)
  const png = readFileSync(drawing)
  expect([[...png.subarray(0, 8)], png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([PNG, size.width, size.height])
  expect((await names()).at(-1)).toBe('diagram.png')
  await expect(diagram).toBeFocused()

  // The formula: Copy TeX, the source between its delimiters. Its middle: Playwright's default point is its first box's,
  // a sliver at its top left that the drawing doesn't cover.
  const formula = win.locator('.tp-math')
  const box = (await formula.boundingBox())!
  await formula.click({ button: 'right', position: { x: box.width / 2, y: box.height / 2 } })
  await expect(menu(win)).toHaveAccessibleName('Formula actions')
  expect(await items(win)).toEqual(['Copy TeX'])
  expect(await axe(win)).toEqual([])
  await item(win, 'Copy TeX').click()
  await expect.poll(async () => (await copied()).at(-1)).toBe(TEX)

  // A remote image that wasn't loaded, and plain text, get no menu, as before.
  await win.locator('.tp-img').filter({ hasText: 'Remote' }).click({ button: 'right' })
  await expect(menu(win)).toHaveCount(0)
  await win.getByText('Plain text.').click({ button: 'right' })
  await expect(menu(win)).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Rendered menu on a local image copies its path and saves its PNG', async () => {
  test.skip(process.platform !== 'win32', 'local images are Windows-only')
  const picture = fixture('rendered-menu-cover.png', PIXEL)
  const file = fixture('rendered-menu-local.md', '# Local\n\n![Cover](rendered-menu-cover.png)\n')
  const folder = mkdtempSync(join(tmpdir(), 'typose-save-'))
  const l = await launch({ file, hooks: true, env: SAVE })
  const { app, win } = l
  await waitRendered(win)
  const image = win.getByRole('img', { name: 'Cover', exact: true })
  await expect(image).toHaveAttribute('src', /^blob:/)
  const copied = await recordClipboard(app)
  const pasted = await imageCopies(win)
  await image.click({ button: 'right' })
  expect(await items(win)).toEqual(['Copy image', 'Copy path', 'Save image as…'])
  await item(win, 'Copy path').click()
  await expect.poll(copied).toEqual([picture])
  await image.click({ button: 'right' })
  await item(win, 'Copy image').click()
  await expect.poll(async () => (await pasted()).length).toBe(1)
  const saved = join(folder, 'cover.png')
  const names = await answerSave(app, saved)
  await image.focus()
  await win.keyboard.press('Shift+F10')
  await win.keyboard.press('ArrowUp')
  await expect(item(win, 'Save image as…')).toBeFocused()
  await win.keyboard.press('Enter')
  await expect.poll(() => existsSync(saved)).toBe(true)
  const bytes = readFileSync(saved)
  expect([[...bytes.subarray(0, 8)], bytes.readUInt32BE(16), bytes.readUInt32BE(20), sha256(bytes)]).toEqual([PNG, 24, 12, (await pasted())[0].sha256])
  expect(await names()).toEqual(['rendered-menu-cover.png'])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a selection that holds or ends in a formula copies its Markdown source, the formula whole', async () => {
  const lines = [String.raw`Area is $\pi r^2$ here.`, String.raw`Ends with $e^{x}$`, String.raw`$a+b$ starts it.`]
  const file = fixture('rendered-menu-math.md', '# Math\n\n' + lines.join('\n\n') + '\n')
  const l = await launch({ file, hooks: true })
  const { app, win } = l
  await waitRendered(win)
  await expect(win.locator('.tp-math .katex')).toHaveCount(3, { timeout: 30_000 })
  const copied = await recordClipboard(app)
  await win.locator('.md-scroller').click()
  // From the start of a paragraph's first text to the end of its last, or a point inside a drawn formula.
  const select = (index: number, inside: 'start' | 'end' | null) => win.locator('.md-column p').nth(index).evaluate((paragraph, inside) => {
    const texts: Text[] = []
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) texts.push(walker.currentNode as Text)
    const inFormula = texts.find(text => text.parentElement!.closest('.katex-html'))!
    const range = document.createRange()
    if (inside === 'start') range.setStart(inFormula, 0)
    else range.setStart(texts[0], 0)
    if (inside === 'end') range.setEnd(inFormula, inFormula.length)
    else range.setEnd(texts.at(-1)!, texts.at(-1)!.length)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
  }, inside)
  await select(0, null)
  await win.keyboard.press('ControlOrMeta+c')
  await expect.poll(async () => (await copied()).at(-1)).toBe(lines[0])
  await select(1, 'end')
  await win.keyboard.press('ControlOrMeta+c')
  await expect.poll(async () => (await copied()).at(-1)).toBe(lines[1])
  await select(2, 'start')
  await win.keyboard.press('ControlOrMeta+c')
  await expect.poll(async () => (await copied()).at(-1)).toBe(lines[2])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Copy TeX and Copy source give the parser\'s text in a callout, a table cell and a quote', async () => {
  // The last quote's tab after `>` reads as spaces: as many as the `>`s it drops, so the two are the same length.
  const file = fixture('rendered-menu-containers.md', ['# Containers', '', '> [!NOTE]', '> $$', String.raw`> \int_0^1 f`, '> $$', '',
    '| a | b |', '|---|---|', String.raw`| $x\|y$ | z |`, '', '> ```mermaid', '> flowchart LR', '>   A --> B', '> ```', '',
    '> ```mermaid', '> flowchart LR', '>\tA --> B', '>\tB --> C', '> ```', ''].join('\n'))
  const l = await launch({ file, hooks: true })
  const { app, win } = l
  await waitRendered(win)
  await expect(win.locator('.tp-math .katex')).toHaveCount(2, { timeout: 30_000 })
  const diagrams = win.getByRole('img', { name: 'Mermaid diagram', exact: true })
  for (const index of [0, 1]) await expect(diagrams.nth(index).locator('iframe')).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  const copied = await recordClipboard(app)
  // Not the source between the delimiters, which holds the quote's `> ` and the table's `\|`.
  for (const [index, tex] of [[0, '\n\\int_0^1 f\n'], [1, 'x|y']] as const) {
    const formula = win.locator('.tp-math').nth(index)
    const box = (await formula.boundingBox())!
    await formula.click({ button: 'right', position: { x: box.width / 2, y: box.height / 2 } })
    await item(win, 'Copy TeX').click()
    await expect.poll(async () => (await copied()).at(-1)).toBe(tex)
  }
  for (const [index, code] of [[0, 'flowchart LR\n  A --> B\n'], [1, 'flowchart LR\n  A --> B\n  B --> C\n']] as const) {
    await diagrams.nth(index).click({ button: 'right' })
    await item(win, 'Copy source').click()
    await expect.poll(async () => (await copied()).at(-1)).toBe(code)
  }
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

/** The 45-node chain (about 17,000 px wide drawn) and an embedded image. Every encode waits 1.2 s first, so a drawing
 *  outlives the press's one-second token on any machine; `encodes()` counts the encodes done. `saved` answers the
 *  dialog with `name` in a temp folder, presses, and checks the PNG written there and its width. */
async function slowChain(name: string) {
  const chain = 'flowchart LR\n  ' + Array.from({ length: 45 }, (_, i) => `c${i}`).join(' --> ') + '\n'
  const file = fixture(name, `# Chain\n\n![Pixel](data:image/png;base64,${PIXEL.toString('base64')})\n\n\`\`\`mermaid\n${chain}\`\`\`\n`)
  const folder = mkdtempSync(join(tmpdir(), 'typose-save-'))
  const l = await launch({ file, hooks: true, env: SAVE })
  const { app, win } = l
  await waitRendered(win)
  const image = win.getByRole('img', { name: 'Pixel', exact: true })
  const diagram = win.getByRole('img', { name: 'Mermaid diagram', exact: true })
  await expect(image).toHaveAttribute('src', /^blob:/)
  await expect(diagram.locator('iframe')).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  const pasted = await imageCopies(win)
  await win.evaluate(() => {
    const state = window as unknown as { encodes: number }
    state.encodes = 0
    const encode = OffscreenCanvas.prototype.convertToBlob
    OffscreenCanvas.prototype.convertToBlob = async function (this: OffscreenCanvas, ...args: Parameters<typeof encode>) {
      await new Promise(done => setTimeout(done, 1200))
      try { return await encode.apply(this, args) } finally { state.encodes++ }
    }
  })
  const width = await diagram.locator('iframe').evaluate(frame => Math.ceil(2 * Number(atob(frame.getAttribute('src')!.split(',')[1]).match(/viewBox="([^"]+)"/)![1].split(/\s+/)[2])))
  const saved = async (name: string, press: () => Promise<void>, expected = width) => {
    const path = join(folder, name)
    await answerSave(app, path)
    await press()
    await expect.poll(() => existsSync(path), { timeout: 60_000 }).toBe(true)
    const png = readFileSync(path)
    expect([[...png.subarray(0, 8)], png.readUInt32BE(16)]).toEqual([PNG, expected])
  }
  const saveDiagram = async () => { await diagram.click({ button: 'right' }); await item(win, 'Save as image…').click() }
  const encodes = () => win.evaluate(() => (window as unknown as { encodes: number }).encodes)
  return { l, app, win, folder, image, diagram, pasted, saved, saveDiagram, encodes }
}

test('Save as image… saves a diagram slow to draw, by mouse and by keyboard, behind a Copy as image, and the last of two presses', async () => {
  const { l, app, win, folder, image, diagram, pasted, saved, saveDiagram } = await slowChain('rendered-menu-chain.md')
  await saved('mouse.png', saveDiagram)
  await saved('keyboard.png', async () => { await diagram.focus(); await win.keyboard.press('Shift+F10'); await win.keyboard.press('End'); await win.keyboard.press('Enter') })
  await saved('queued.png', async () => {
    await diagram.click({ button: 'right' })
    await item(win, 'Copy as image').click()
    await saveDiagram()
  })
  // A second press while the first save draws: the first ends without the dialog or a notice, and the second saves.
  await saved('twice.png', async () => { await saveDiagram(); await win.waitForTimeout(300); await saveDiagram() })
  // So does a Save image as… on an image while the diagram's save draws.
  await saved('pixel.png', async () => {
    await saveDiagram()
    await image.click({ button: 'right' })
    await item(win, 'Save image as…').click()
  }, 24)
  const names = await answerSave(app, null)
  expect(await names()).toEqual([...Array(4).fill('diagram.png'), 'Pixel.png'])
  expect(readdirSync(folder).sort()).toEqual(['keyboard.png', 'mouse.png', 'pixel.png', 'queued.png', 'twice.png'])
  await expect.poll(async () => (await pasted()).length, { timeout: 60_000 }).toBe(1)
  await expect(win.locator('.reader-card .banner[role="status"]')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a save or an image copy waiting behind a slow drawing keeps its place through a scroll and a Copy as image, and a closed tab\'s save ends', async () => {
  const { l, app, win, folder, image, diagram, pasted, saved, saveDiagram, encodes } = await slowChain('rendered-menu-chain-queue.md')
  const twice = async () => { await saveDiagram(); await win.waitForTimeout(300); await saveDiagram() }
  // A wheel notch while the later of two saves waits: the selection's cancel doesn't drop it.
  await saved('wheel.png', async () => { await twice(); await win.waitForTimeout(500); await diagram.hover(); await win.mouse.wheel(0, 40) })
  // A Copy as image after two presses waits behind the save and doesn't drop it: both happen.
  await saved('copied.png', async () => {
    await twice()
    await win.waitForTimeout(300)
    await diagram.click({ button: 'right' })
    await item(win, 'Copy as image').click()
  })
  await expect.poll(async () => (await pasted()).length, { timeout: 60_000 }).toBe(1)
  // Copy image on the image, waiting behind a slow save, then a wheel notch: it still copies.
  await saved('behind.png', async () => {
    await saveDiagram()
    await image.click({ button: 'right' })
    await item(win, 'Copy image').click()
    await image.hover()
    await win.mouse.wheel(0, 40)
  })
  await expect.poll(async () => (await pasted()).length, { timeout: 60_000 }).toBe(2)
  expect((await pasted())[1]).toMatchObject({ types: ['image/png'], width: 24, height: 12 })
  const names = await answerSave(app, join(folder, 'closed.png'))
  expect(await names()).toEqual(Array(3).fill('diagram.png'))
  await expect(win.locator('.reader-card .banner[role="status"]')).toHaveCount(0)
  // A save whose tab closes while it draws ends there: no dialog, no file, and the document's charge all goes.
  const drawn = await encodes()
  await saveDiagram()
  await win.waitForTimeout(300)
  await win.keyboard.press('ControlOrMeta+W')
  await expect.poll(encodes, { timeout: 60_000 }).toBe(drawn + 1)
  await win.waitForTimeout(500)
  expect(await names()).toEqual(Array(3).fill('diagram.png'))
  expect(readdirSync(folder).sort()).toEqual(['behind.png', 'copied.png', 'wheel.png'])
  await expectReleasedDocuments(win)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})
