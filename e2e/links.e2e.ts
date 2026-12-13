import { type Page, expect } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FIXTURES, type TestHooks, assertNetLog, axe, debugStats, finish, fixture, holdReply, killCore, launch, stubExternal, stubOpenDialog, test, waitRendered } from './app'


const waitHeld = (win: Page) => expect.poll(() => win.evaluate(() => typeof (window as unknown as { releaseLink?: () => void }).releaseLink)).toBe('function')
const release = (win: Page) => win.evaluate(() => (window as unknown as { releaseLink: () => void }).releaseLink())
const frames = (win: Page) => win.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

test('external links hand off once, while unsafe and missing targets keep the reader in place without network requests', async () => {
  const log = test.info().outputPath('links-netlog.json')
  const l = await launch({ file: fixture('links.md', [
    '# Links', '',
    '[HTTPS](https://example.invalid/readme?x=1#target)', '',
    '[HTTP](http://example.invalid/notes)', '',
    '[Mail](mailto:reader@example.invalid?subject=Notes)', '',
    '[Unsafe](javascript:alert(1))', '',
    '[Local](other.md)', '',
    '[Config](link-config.toml)', '',
    '[Share](file://server/share/file.md)', ''
  ].join('\n')), netlog: log })
  const { win } = l
  const calls = await stubExternal(l.app)
  await waitRendered(win)
  for (const [name, url] of [
    ['HTTPS', 'https://example.invalid/readme?x=1#target'],
    ['HTTP', 'http://example.invalid/notes'],
    ['Mail', 'mailto:reader@example.invalid?subject=Notes']
  ]) {
    const before = await calls()
    await win.getByRole('link', { name, exact: true }).click()
    await expect.poll(calls).toEqual([...before, url])
  }
  for (const name of ['Unsafe', 'Local', 'Share']) await win.getByRole('link', { name, exact: true }).click()
  // Windows holds a local capability, so the missing target is known once its open fails; elsewhere local links are refused.
  await expect(win.getByRole('link', { name: 'Local', exact: true })).toHaveAttribute('title', process.platform === 'win32' ? 'Not found: other.md' : 'Not opened: other.md')
  if (process.platform === 'win32') {
    await win.getByRole('link', { name: 'Config', exact: true }).click()
    await expect(win.getByRole('link', { name: 'Config', exact: true })).toHaveAttribute('title', 'Not found: link-config.toml')
  }
  expect(await calls()).toHaveLength(3)
  await expect(win.locator('.card-name')).toHaveText('links.md')
  expect(l.pageErrors).toEqual([])
  await finish(l)
  expect(assertNetLog(log)).toContain('PASS')
})

test('a link notice stays with its tab: absent on another tab, back on return, gone after the tab reloads', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const a = fixture('notice-tab-a.md', ['# Notice A', '', '[Config](link-config.toml)', ''].join('\n'))
  const b = fixture('notice-tab-b.md', '# Notice B\n')
  const l = await launch({ file: [a, b] })
  const { win } = l
  const tab = (name: string) => win.getByRole('tab', { name, exact: true })
  await waitRendered(win)
  await tab('notice-tab-a.md').click()
  await waitRendered(win)
  await win.getByRole('link', { name: 'Config', exact: true }).click()
  await expect(win.locator('.banner')).toContainText('Cannot open link · file not found')
  await tab('notice-tab-b.md').click()
  await expect(win.locator('.card-name')).toHaveText('notice-tab-b.md')
  await expect(win.locator('.banner')).toHaveCount(0)
  await tab('notice-tab-a.md').click()
  await expect(win.locator('.card-name')).toHaveText('notice-tab-a.md')
  await expect(win.locator('.banner')).toContainText('Cannot open link · file not found')
  // Right after the tab is re-selected its card is still opening, and Reload does nothing until it is open: the Raw
  // click waits for that.
  await win.getByRole('tab', { name: 'Raw', exact: true }).click()
  await expect(win.locator('.banner')).toContainText('Cannot open link · file not found')
  await win.keyboard.press('ControlOrMeta+r')
  await expect(win.locator('.banner')).toHaveCount(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('percent-encoded heading targets and mixed-case footnotes scroll and focus their destination', async () => {
  const file = fixture('jump-links.md', [
    '# Top', '', '[Heading](#caf%C3%A9)', '', 'A note[^NOTE].', '',
    ...Array.from({ length: 160 }, (_, i) => `Paragraph ${i}.\n`),
    '## Café', '', 'Heading destination.', '',
    ...Array.from({ length: 80 }, (_, i) => `After ${i}.\n`),
    '[^note]: Footnote destination.', ''
  ].join('\n'))
  const l = await launch({ file })
  const { win } = l
  await stubExternal(l.app)
  await waitRendered(win)
  await win.getByRole('link', { name: 'Heading', exact: true }).click()
  const heading = win.getByRole('heading', { name: 'Café', exact: true })
  await expect(heading).toBeFocused()
  const top = () => win.locator('.md-scroller').evaluate((el) => el.scrollTop)
  expect(await top()).toBeGreaterThan(0)
  await win.locator('.md-scroller').evaluate((el) => { el.scrollTop = 0 })
  await win.locator('.md-column sup a').first().click()
  await expect.poll(() => win.evaluate(() => document.activeElement?.textContent?.includes('Footnote destination.') ?? false)).toBe(true)
  expect(await top()).toBeGreaterThan(0)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a delayed fragment response cannot override reading after the reader moves', async () => {
  const l = await launch({ hooks: true, file: fixture('delayed-link.md', [
    '# Top', '', '[Jump](#destination)', '',
    ...Array.from({ length: 160 }, (_, i) => `Paragraph ${i}.\n`), '## Destination', ''
  ].join('\n')) })
  const { win } = l
  await waitRendered(win)
  await holdReply(win, 'resolve', 'releaseLink')
  await win.getByRole('link', { name: 'Jump', exact: true }).click()
  await waitHeld(win)
  await win.locator('.md-scroller').focus()
  const top = () => win.locator('.md-scroller').evaluate((el) => el.scrollTop)
  // scrollend is no proof the reader moved: Chromium fires it for a key scroll that ends without moving, and macOS runs
  // 42898553765 and 43082094415 read 0 after it. Press until the view has moved, then until it holds still.
  await expect(async () => {
    await win.keyboard.press('PageDown')
    await expect.poll(top, { timeout: 2_000 }).toBeGreaterThan(0)
  }).toPass({ timeout: 10_000 })
  await expect.poll(async () => { const at = await top(); await frames(win); return at === await top() }).toBe(true)
  const before = await top()
  await release(win)
  await frames(win)
  expect(await top()).toBe(before)
  await expect(win.locator('.md-scroller')).toBeFocused()
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a replaced document cannot hand off a delayed external target', async () => {
  const l = await launch({ hooks: true, file: fixture('old-link.md', '# Old\n\n[External](https://example.invalid/old)\n') })
  const { win } = l
  const calls = await stubExternal(l.app)
  await waitRendered(win)
  await holdReply(win, 'resolve', 'releaseLink')
  await win.getByRole('link', { name: 'External', exact: true }).click()
  await waitHeld(win)
  const next = fixture('new-link.md', '# New document\n')
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), next)
  await expect(win.locator('.card-name')).toHaveText('new-link.md')
  await waitRendered(win)
  await release(win)
  await frames(win)
  expect(await calls()).toEqual([])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the release preload refuses invalid external destinations before any OS handoff', async () => {
  const l = await launch()
  const { win } = l
  await expect(win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  const calls = await stubExternal(l.app)
  const results = await win.evaluate(async () => {
    const api = (window as unknown as { typose: { openExternal: (url: unknown) => Promise<boolean> } }).typose
    return Promise.all([null, 17, {}, 'javascript:alert(1)', 'file://server/share/x.md', 'https://example.invalid/' + 'a'.repeat(32768), 'https://example.invalid/' + String.fromCharCode(10)]
      .map((url) => api.openExternal(url)))
  })
  expect(results).toEqual([false, false, false, false, false, false, false])
  expect(await calls()).toEqual([])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('nested local Markdown and text links inherit the preview route and Reload through it', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  fixture('local-next.md', '# Next document\n\n[Text](local-text.txt)\n')
  const text = fixture('local-text.txt', 'First local text\n')
  const l = await launch({ file: fixture('local-start.md', '# Start\n\n[Next](local-next.md)\n') })
  const { win } = l
  await waitRendered(win)
  await win.getByRole('link', { name: 'Next', exact: true }).click()
  const preview = win.getByRole('dialog', { name: 'Link preview' })
  await expect(preview.locator('.card-name')).toHaveText('local-next.md')
  await waitRendered(preview)
  await expect(preview.getByRole('heading', { name: 'Next document' })).toBeVisible()
  await preview.getByRole('link', { name: 'Text', exact: true }).click()
  await expect(preview.locator('.card-name')).toHaveText('local-text.txt')
  await expect(preview.locator('.vl-row .text').first()).toHaveText('First local text')
  writeFileSync(text, 'Second local text\n')
  await win.keyboard.press('ControlOrMeta+r')
  await expect(preview.locator('.raw-host')).toHaveAttribute('data-gen', '2')
  await expect(preview.locator('.vl-row .text').first()).toHaveText('Second local text')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a local target cannot regain manual path privileges after a core restart', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const target = fixture('local-restart-next.md', '# Local restart target\n')
  const l = await launch({ hooks: true, file: fixture('local-restart-start.md', '# Start\n\n[Next](local-restart-next.md)\n') })
  const { win } = l
  await waitRendered(win)
  await win.getByRole('link', { name: 'Next', exact: true }).click({ modifiers: ['Control'] })
  await expect(win.locator('.card-name')).toHaveText('local-restart-next.md')
  await waitRendered(win)
  killCore(l)
  await expect(win.locator('.card-message p')).toContainText("Typose's core stopped")
  await expect(win.locator('.card-message .open-button')).toHaveText(['Open file…'])
  await expect(win.getByRole('button', { name: 'Reopen', exact: true })).toHaveCount(0)
  await stubOpenDialog(l.app, target)
  await win.locator('.card-message .open-button').click()
  await waitRendered(win)
  await expect(win.getByRole('heading', { name: 'Local restart target' })).toBeVisible()
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a source change after local resolution keeps the current view and raises its Reload banner', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  fixture('local-race-target.md', '# Target\n')
  const source = fixture('local-race-source.md', '# Original source\n\n[Next](local-race-target.md)\n')
  const l = await launch({ hooks: true, file: source })
  const { win } = l
  await waitRendered(win)
  await expect.poll(async () => (await debugStats(win)).jobs).toBe(0)
  await holdReply(win, 'resolve', 'releaseLink')
  await win.getByRole('link', { name: 'Next', exact: true }).click()
  await waitHeld(win)
  writeFileSync(source, '# Changed source\n')
  await release(win)
  await expect(win.locator('.banner')).toHaveText('Changed on disk · Reload (Ctrl+R)')
  await expect(win.getByRole('heading', { name: 'Original source', exact: true })).toBeVisible()
  await expect(win.locator('.card-name')).toHaveText('local-race-source.md')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('retargeting a local ancestor to a junction refuses Reload without reopening the display path', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const root = join(FIXTURES, 'local-retarget')
  const moved = join(FIXTURES, 'local-retarget-held')
  const other = join(FIXTURES, 'local-retarget-other')
  for (const dir of [root, moved, other]) expect(dirname(dir)).toBe(FIXTURES)
  for (const dir of [root, moved, other]) rmSync(dir, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  mkdirSync(other)
  writeFileSync(join(root, 'next.md'), '# Original local file\n')
  writeFileSync(join(other, 'next.md'), '# Wrong target\n')
  const l = await launch({ file: fixture('local-retarget-start.md', '# Start\n\n[Next](local-retarget/next.md)\n') })
  try {
    const { win } = l
    await waitRendered(win)
    await win.getByRole('link', { name: 'Next', exact: true }).click({ modifiers: ['Control'] })
    await waitRendered(win)
    await expect(win.getByRole('heading', { name: 'Original local file' })).toBeVisible()
    const held = join(FIXTURES, 'local-retarget-held.md')
    expect(dirname(held)).toBe(FIXTURES)
    renameSync(join(root, 'next.md'), held)
    renameSync(root, moved)
    renameSync(held, join(moved, 'next.md'))
    symlinkSync(other, root, 'junction')
    await win.keyboard.press('ControlOrMeta+r')
    await expect(win.locator('.card-message p')).toContainText("Can't open")
    await expect(win.locator('.card-message .open-button')).toHaveText(['Locate…', 'Close'])
    await expect(win.locator('.card')).not.toContainText('Wrong target')
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    for (const dir of [root, moved, other]) rmSync(dir, { recursive: true, force: true })
  }
})

test('a file:/// link opens only inside an open folder: refused outside every one, opened on the next click once its folder is added', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  const root = mkdtempSync(join(FIXTURES, 'link-folder-'))
  mkdirSync(join(root, 'notes'))
  const target = join(root, 'notes', 'away.md')
  writeFileSync(target, '# Away notes\n')
  const href = pathToFileURL(target).href
  const l = await launch({ file: fixture('absolute-link.md', `# Absolute link\n\n[Away](${href})\n`) })
  try {
    const { win } = l
    await waitRendered(win)
    const link = win.getByRole('link', { name: 'Away', exact: true })
    await link.click()
    await expect(win.locator('.banner')).toContainText('Not inside an open folder · add its folder to open it')
    await expect(link).toHaveAttribute('title', `Not opened: ${href}`)
    await expect(win.locator('.card-name')).toHaveText('absolute-link.md')
    await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    // The same link, never redrawn, opens through that folder, scoped to it.
    await link.click({ modifiers: ['ControlOrMeta'] })
    await expect(win.locator('.card-name')).toHaveText('away.md')
    await waitRendered(win)
    await expect(win.getByRole('heading', { name: 'Away notes', exact: true })).toBeVisible()
    await expect(win.locator('.card-parent')).toContainText(`${basename(root)} / notes`)
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a file opened by itself opens relative links in its own folder and below, and one above it only once that folder is open', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  const root = mkdtempSync(join(FIXTURES, 'own-folder-'))
  mkdirSync(join(root, 'docs', 'sub'), { recursive: true })
  writeFileSync(join(root, 'README.md'), '# Readme above\n')
  writeFileSync(join(root, 'docs', 'b.md'), '# Beside\n')
  writeFileSync(join(root, 'docs', 'sub', 'c.md'), '# Below\n')
  const source = join(root, 'docs', 'a.md')
  writeFileSync(source, '# Own folder\n\n[Beside](./b.md) [Below](sub/c.md) [Above](../README.md)\n')
  const l = await launch({ file: source })
  try {
    const { win } = l
    await waitRendered(win)
    const preview = win.getByRole('dialog', { name: 'Link preview' })
    for (const [name, file] of [['Beside', 'b.md'], ['Below', 'c.md']]) {
      await win.getByRole('link', { name, exact: true }).click()
      await expect(preview.locator('.card-name')).toHaveText(file)
      await win.keyboard.press('Escape')
      await expect(preview).toHaveCount(0)
    }
    const above = win.getByRole('link', { name: 'Above', exact: true })
    await above.click()
    await expect(win.locator('.banner')).toContainText('Not inside an open folder · add its folder to open it')
    await expect(win.locator('.card-name')).toHaveText('a.md')
    await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    await above.click({ modifiers: ['ControlOrMeta'] })
    await expect(win.locator('.card-name')).toHaveText('README.md')
    await waitRendered(win)
    await expect(win.getByRole('heading', { name: 'Readme above', exact: true })).toBeVisible()
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('dismissing a pending preview retires the target before showing a queued file', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  fixture('local-delayed-target.md', '# Delayed target\n')
  const l = await launch({ hooks: true, file: fixture('local-delayed-start.md', '# Start\n\n[Next](local-delayed-target.md)\n') })
  const { win } = l
  await waitRendered(win)
  await holdReply(win, 'openLocal', 'releaseLink')
  await win.getByRole('link', { name: 'Next', exact: true }).click()
  await waitHeld(win)
  const replacement = fixture('local-delayed-replacement.md', '# Replacement\n')
  await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), replacement)
  const preview = win.getByRole('dialog', { name: 'Link preview' })
  await expect(preview).toBeVisible()
  await win.keyboard.press('Escape')
  await release(win)
  await expect(preview).toHaveCount(0)
  await expect(win.locator('.card-name')).toHaveText('local-delayed-replacement.md')
  await waitRendered(win)
  await expect.poll(async () => (await debugStats(win)).docs).toBe(2)
  await expect(win.getByRole('heading', { name: 'Replacement', exact: true })).toBeVisible()
  await win.getByRole('tab', { name: 'local-delayed-start.md', exact: true }).click()
  await waitRendered(win)
  await expect(win.getByRole('heading', { name: 'Start', exact: true })).toBeVisible()
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

/** A Claude Code session in `root`, written at test time, whose `Read` call names `file`. */
function toolSession(root: string, file: string): string {
  const session = join(root, 'session.jsonl')
  writeFileSync(session, [
    { type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'Read the notes' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }] } },
    { type: 'user', uuid: 'r1', parentUuid: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Notes read' }] } }
  ].map((record) => JSON.stringify(record) + '\n').join(''))
  return session
}

test('a tool call path opens through the open folder it lies in, scoped to it, and says why inside none', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  const root = mkdtempSync(join(FIXTURES, 'tool-path-'))
  mkdirSync(join(root, 'src'))
  const file = join(root, 'src', 'notes.md')
  writeFileSync(file, '# Tool path notes\n')
  const l = await launch({ hooks: true, file: toolSession(root, file) })
  try {
    const { win } = l
    const card = win.locator('.reader-card').first(), call = card.locator('.transcript-tool[data-tool-id="t1"]')
    await expect(card.locator('[data-lens="transcript"]')).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await debugStats(win)).tasks).toBe(0)
    const before = await debugStats(win)
    await win.evaluate(() => {
      const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
      const methods: string[] = (window as unknown as { methods: string[] }).methods = []
      core.call = (method, params) => { methods.push(method); return call(method, params) }
    })
    // Nothing at render: drawing the call's path as a link opens, resolves and probes nothing.
    await call.locator('> summary').click()
    const link = call.getByRole('link', { name: file, exact: true })
    await expect(link).toBeVisible()
    await expect.poll(async () => (await debugStats(win)).tasks).toBe(0)
    const drawn = await debugStats(win)
    expect([drawn.docs, drawn.handles]).toEqual([before.docs, before.handles])
    const methods = await win.evaluate(() => (window as unknown as { methods: string[] }).methods)
    for (const method of ['open', 'openLocal', 'openChild', 'openToolPath', 'resolve', 'listFolder']) expect(methods).not.toContain(method)
    expect(await axe(win)).toEqual([])
    // Inside no open folder: the refusal states itself, and the reader stays on the session.
    await link.evaluate((element) => { element.dataset.pin = '1' })
    await link.click({ modifiers: ['ControlOrMeta'] })
    await expect(card.locator('.banner')).toContainText('Not inside an open folder · add its folder to open it')
    await expect(link).toHaveAttribute('title', `Not opened: ${file}`)
    await expect(card.locator('.card-name')).toHaveText('session.jsonl')
    // The folder added, the same link, never redrawn, opens the file by keyboard, scoped to that folder.
    await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    await expect(link).toHaveAttribute('data-pin', '1')
    await link.focus()
    await win.keyboard.press('ControlOrMeta+Enter')
    await expect(card.locator('.card-name')).toHaveText('notes.md')
    await waitRendered(card)
    await expect(card.getByRole('heading', { name: 'Tool path notes', exact: true })).toBeVisible()
    await expect(card.locator('.card-parent')).toContainText(`${basename(root)} / src`)
    // Its file is in a tab now: the same link selects that tab.
    await win.getByRole('tab', { name: 'session.jsonl', exact: true }).click()
    await expect(card.locator('[data-lens="transcript"]')).toBeVisible({ timeout: 30_000 })
    await call.locator('> summary').click()
    await link.click({ modifiers: ['ControlOrMeta'] })
    await expect(card.locator('.card-name')).toHaveText('notes.md')
    await expect(win.locator('.file-tab')).toHaveCount(2)
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a tool call path clicked again leaves the side card that shows its file live', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  const root = mkdtempSync(join(FIXTURES, 'tool-again-')), file = join(root, 'grow.txt')
  writeFileSync(file, 'first line\n')
  const l = await launch({ hooks: true, file: toolSession(root, file) })
  try {
    const { win } = l
    await (await l.app.browserWindow(win)).evaluate((w) => w.setSize(1500, 900))
    await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    const call = win.locator('.reader-card').first().locator('.transcript-tool[data-tool-id="t1"]'), side = win.locator('.reader-card').nth(1)
    await call.locator('> summary').click()
    const link = call.getByRole('link', { name: file, exact: true })
    await link.click({ modifiers: ['Shift'] })
    await expect(side.locator('.vl-row .text').first()).toHaveText('first line')
    // The second copy opens on the side card's own surface and closes again: the tab on screen has to get its view back.
    await win.evaluate(() => {
      const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
      const methods: string[] = (window as unknown as { methods: string[] }).methods = []
      core.call = (method, params) => { const reply = call(method, params); void reply.finally(() => methods.push(method)).catch(() => {}); return reply }
    })
    await link.click({ modifiers: ['Shift'] })
    await expect.poll(() => win.evaluate(() => (window as unknown as { methods: string[] }).methods)).toContain('close')
    appendFileSync(file, 'second line\n')
    await expect(side.locator('.vl-row .text', { hasText: 'second line' })).toBeVisible()
    await expect(side.locator('.file-tab')).toHaveCount(1)
    await expect(side.locator('.vl-scroller')).toBeFocused()
    // The file rewritten: the tab keeps the old text, so the link opens the new one beside it.
    writeFileSync(file, 'rewritten line\n')
    await expect(side.locator('.banner')).toContainText('Changed on disk')
    await link.click({ modifiers: ['Shift'] })
    await expect(side.locator('.vl-row .text').first()).toHaveText('rewritten line')
    await expect(side.locator('.file-tab')).toHaveCount(2)
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a tool call path whose file opens is not shown as an earlier File not found tab', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  const root = mkdtempSync(join(FIXTURES, 'tool-late-')), file = join(root, 'late.md')
  const l = await launch({ hooks: true, file: [file, toolSession(root, file)] })
  try {
    const { win } = l, card = win.locator('.reader-card').first()
    await win.getByRole('tab', { name: 'late.md', exact: true }).click()
    await expect(card.locator('.card-state')).toContainText('File not found')
    writeFileSync(file, '# Late notes\n')
    await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    await win.getByRole('tab', { name: 'session.jsonl', exact: true }).click()
    const call = card.locator('.transcript-tool[data-tool-id="t1"]')
    await call.locator('> summary').click()
    await call.getByRole('link', { name: file, exact: true }).click({ modifiers: ['ControlOrMeta'] })
    await expect(card.getByRole('heading', { name: 'Late notes', exact: true })).toBeVisible()
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a link in a Transcript message says Typose does not open it, and sends nothing to the core', async () => {
  const file = fixture('transcript-message-link.jsonl', [
    { type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'Read [the notes](notes.md)' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', content: 'Reply fixture' } },
    { type: 'user', uuid: 'u2', parentUuid: 'a1', message: { role: 'user', content: 'Done fixture' } }
  ].map((record) => JSON.stringify(record) + '\n').join(''))
  const l = await launch({ hooks: true, file })
  const { win } = l
  const card = win.locator('.reader-card').first()
  await expect(card.locator('[data-lens="transcript"]')).toBeVisible({ timeout: 30_000 })
  await win.evaluate(() => {
    const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core, call = core.call.bind(core)
    const methods: string[] = (window as unknown as { methods: string[] }).methods = []
    core.call = (method, params) => { methods.push(method); return call(method, params) }
  })
  await card.locator('.transcript-markdown a', { hasText: 'the notes' }).click()
  await expect(card.locator('.banner')).toHaveText("Typose doesn't open links in a Transcript's messages yet")
  await expect(win.locator('.reader-card')).toHaveCount(1)
  expect(await win.evaluate(() => (window as unknown as { methods: string[] }).methods)).not.toContain('openLocal')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a link whose file is refused only at its open says why on the card that was clicked, for every gesture', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  // A folder with a document's name: resolve only normalizes the path, so the open is the first to refuse it.
  const source = fixture('refused-open.md', '# Refused\n\n[Folder](refused-folder.md)\n\n[Nowhere](#nowhere)\n')
  mkdirSync(join(dirname(source), 'refused-folder.md'), { recursive: true })
  const l = await launch({ file: source })
  const { win } = l
  const card = win.locator('.reader-card').first(), link = win.getByRole('link', { name: 'Folder', exact: true })
  await waitRendered(win)
  const gestures: ('Shift' | 'ControlOrMeta')[][] = [[], ['Shift'], ['ControlOrMeta']]
  for (const modifiers of gestures) {
    // Another notice between, so each refusal has to say itself.
    await win.getByRole('link', { name: 'Nowhere', exact: true }).click()
    await expect(card.locator('.banner')).toHaveText('Heading or footnote not found in this file')
    await link.click({ modifiers })
    await expect(card.locator('.banner')).toContainText('Cannot open link · ')
    await expect(link).toHaveAttribute('title', 'Not opened: refused-folder.md')
    await expect(win.locator('.reader-card')).toHaveCount(1) // no preview and no side card left behind
  }
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

for (const [gesture, modifiers] of [['click', []], ['Shift+click', ['Shift']]] as [string, 'Shift'[]][]) test(`with memory nearly full, a ${gesture} on a link says why on the card that was clicked`, async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  fixture('memory-target.md', '# Target\n')
  const l = await launch({ hooks: true, file: fixture('memory-link.md', '# Memory\n\n[Target](memory-target.md)\n') })
  const { win } = l
  await (await l.app.browserWindow(win)).evaluate((w) => w.setSize(1500, 900))
  const card = win.locator('.reader-card').first()
  await waitRendered(win)
  await expect.poll(async () => (await debugStats(win)).tasks).toBe(0)
  // Enough for the new card, and too little for what it needs next. Closing it clears what the window said about that.
  // One gesture per launch: the first leaves the window's share paid, so a second never meets this refusal.
  const { limit, used } = (await debugStats(win)).ledger
  await debugStats(win, { limit: used + (50 << 20) })
  await win.getByRole('link', { name: 'Target', exact: true }).click({ modifiers })
  await expect(card.locator('.banner')).toHaveText("Cannot open link · Typose's memory budget is full. Close a file, then try again")
  await expect(win.locator('.reader-card')).toHaveCount(1)
  await debugStats(win, { limit })
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('off Windows a tool call path is drawn as a link whose click says local file links are not supported', async () => {
  test.skip(process.platform === 'win32', 'the platform refusal is for systems without the local capability backend')
  const root = mkdtempSync(join(FIXTURES, 'tool-path-'))
  const file = join(root, 'notes.md')
  writeFileSync(file, '# Tool path notes\n')
  const l = await launch({ hooks: true, file: toolSession(root, file) })
  try {
    const { win } = l
    const card = win.locator('.reader-card').first(), call = card.locator('.transcript-tool[data-tool-id="t1"]')
    await expect(card.locator('[data-lens="transcript"]')).toBeVisible({ timeout: 30_000 })
    await call.locator('> summary').click()
    const link = call.getByRole('link', { name: file, exact: true })
    await link.click({ modifiers: ['ControlOrMeta'] })
    await expect(card.locator('.banner')).toContainText('local file links are not supported on this platform')
    await expect(card.locator('.card-name')).toHaveText('session.jsonl')
    expect(l.pageErrors).toEqual([])
  } finally {
    await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})
