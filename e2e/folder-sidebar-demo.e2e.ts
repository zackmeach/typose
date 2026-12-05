import { expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { FIXTURES, axe, finish, launch, stubOpenDialog, test, waitRendered } from './app'
import { armPlaceProbe, readPlaceProbe } from './place-probe'

function makeFolderFixture(): string {
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'folder-sidebar-'))
  mkdirSync(join(root, 'docs'))
  mkdirSync(join(root, 'guide'))
  writeFileSync(join(root, 'docs', 'A.md'), [
    '# Source A',
    ...Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`),
    '[Guide](/guide/B.md)',
    ''
  ].join('\n\n'))
  writeFileSync(join(root, 'guide', 'B.md'), '# Destination B\n')
  writeFileSync(join(root, 'docs', '.hidden.md'), '# Hidden\n')
  writeFileSync(join(root, 'tool.exe'), 'not an executable')
  return root
}

function makeCsvFolderFixture(): string {
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'folder-csv-'))
  writeFileSync(join(root, 'launch-plan.md'), '# Launch plan\n\nOpen [tasks.csv](tasks.csv) from the tree or this link.\n')
  writeFileSync(join(root, 'tasks.csv'), 'id,title\r\n001,Write the brief\r\n002,Review the draft\r\n')
  return root
}

async function activateTreeItem(win: Awaited<ReturnType<typeof launch>>['win'], name: string): Promise<void> {
  const item = win.getByRole('treeitem', { name, exact: true })
  await item.focus()
  await win.keyboard.press('Enter')
}

async function expandTreeItem(win: Awaited<ReturnType<typeof launch>>['win'], name: string): Promise<void> {
  const item = win.getByRole('treeitem', { name, exact: true })
  await expect(item).toHaveAttribute('aria-expanded', /^(true|false)$/)
  if (await item.getAttribute('aria-expanded') === 'false') await activateTreeItem(win, name)
}

async function showSidebar(win: Awaited<ReturnType<typeof launch>>['win']): Promise<void> {
  const show = win.getByRole('button', { name: 'Show sidebar', exact: true })
  await expect(show).toBeVisible()
  await show.click()
  await expect(win.getByRole('complementary', { name: 'Files sidebar' })).toBeVisible()
  await expect(win.getByRole('button', { name: /Add folder/ })).toBeVisible()
}

test('folder tree opens CSV from Markdown after a link preview was promoted and its side card closed', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const root = makeCsvFolderFixture()
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ hooks: true })
    const { win } = l
    await showSidebar(win)
    await stubOpenDialog(l.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    await expandTreeItem(win, basename(root))
    await activateTreeItem(win, 'launch-plan.md')
    await waitRendered(win)

    const source = win.locator('.reader-card').first()
    const link = source.getByRole('link', { name: 'tasks.csv', exact: true })
    await link.click()
    const preview = win.getByRole('dialog', { name: 'Link preview', exact: true })
    await expect(preview.getByRole('grid', { name: 'CSV grid', exact: true })).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
    await preview.getByRole('button', { name: 'Open to side', exact: true }).click()
    const side = win.getByRole('region', { name: 'Reader card 2', exact: true })
    await expect(side.locator('.card-name')).toHaveText('tasks.csv')
    await side.getByRole('button', { name: 'Close card', exact: true }).click()
    await expect(win.locator('.reader-card')).toHaveCount(1)

    const tasksItem = win.getByRole('treeitem', { name: 'tasks.csv', exact: true })
    await expect(tasksItem).toBeVisible()
    await tasksItem.locator('.folder-row').click()
    const card = win.locator('.reader-card').first()
    await expect(card.locator('.card-name')).toHaveText('tasks.csv')
    const grid = card.getByRole('grid', { name: 'CSV grid', exact: true })
    await expect(grid).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
    await expect(grid.getByRole('gridcell').filter({ hasText: 'Write the brief' })).toBeVisible()
    expect(l.pageErrors).toEqual([])
  } finally {
    if (l) await finish(l)
    rmSync(root, { recursive: true, force: true })
  }
})

test('folder tree opens a nested Markdown link and Back restores the source place', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const root = makeFolderFixture()
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const live = await launch({ hooks: true })
    l = live
    const { win } = live
    await showSidebar(win)
    await stubOpenDialog(live.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toBeVisible()
    await expect.poll(() => live.app.evaluate(() => (globalThis as { dialogCalls?: number }).dialogCalls)).toBe(1)

    await expandTreeItem(win, basename(root))
    await expandTreeItem(win, 'docs')
    await expect(win.getByRole('treeitem', { name: '.hidden.md', exact: true })).toHaveCount(0)
    await activateTreeItem(win, 'A.md')
    await waitRendered(win)
    await expect(win.getByRole('heading', { name: 'Source A', exact: true })).toBeVisible()
    await expect(win.locator('.card-parent')).toContainText(`${basename(root)} / docs`)

    const sourceCard = win.locator('.reader-card').first()
    const guide = sourceCard.getByRole('link', { name: 'Guide', exact: true })
    await guide.scrollIntoViewIfNeeded()
    await armPlaceProbe(guide)
    await guide.click()
    const preview = win.getByRole('dialog', { name: 'Link preview', exact: true })
    await expect(preview).toBeVisible()
    await waitRendered(preview)
    await expect(preview.getByRole('heading', { name: 'Destination B', exact: true })).toBeVisible()
    await expect(preview.locator('.card-parent')).toContainText(`${basename(root)} / guide`)
    const sourceDuringPreview = await readPlaceProbe(guide)
    expect(sourceDuringPreview.sameNodes).toBe(true)
    expect(sourceDuringPreview.scrollTop).toBe(sourceDuringPreview.originScrollTop)
    expect(Math.abs(sourceDuringPreview.anchorTop - sourceDuringPreview.originAnchorTop)).toBeLessThanOrEqual(1)
    await preview.getByRole('button', { name: 'Close preview', exact: true }).click()
    await expect(preview).toHaveCount(0)
    await expect(sourceCard.locator('.card-name')).toHaveText('A.md')
    await waitRendered(sourceCard)
    await expect(win.getByRole('heading', { name: 'Source A', exact: true })).toBeVisible()
    await expect(guide).toBeInViewport()
    await expect(guide).toBeFocused()
    const sourceAfterClose = await readPlaceProbe(guide)
    expect(sourceAfterClose.sameNodes).toBe(true)
    expect(sourceAfterClose.scrollTop).toBe(sourceAfterClose.originScrollTop)
    expect(Math.abs(sourceAfterClose.anchorTop - sourceAfterClose.originAnchorTop)).toBeLessThanOrEqual(1)

    await activateTreeItem(win, 'tool.exe')
    await expect(win.locator('.card-name')).toHaveText('A.md')
    await expect(win.getByRole('dialog', { name: 'Typose won\'t run tool.exe', exact: true })).toBeVisible() // Z79's sheet
    await win.keyboard.press('Escape')
    expect(live.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('folder refresh discovers new files, resize stays bounded, and removal retains the open source', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const root = makeFolderFixture()
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const live = await launch({ hooks: true })
    l = live
    const { win } = live
    await win.setViewportSize({ width: 800, height: 800 })
    const cardBeforeOverlay = await win.locator('.card').boundingBox()
    if (!cardBeforeOverlay) throw new Error('Reader card has no bounding box before showing the sidebar')
    await showSidebar(win)
    await expect(win.getByRole('button', { name: 'Hide sidebar', exact: true })).toBeVisible()
    await expect(win.locator('.folder-sidebar[data-overlay]')).toBeVisible()
    await expect.poll(async () => {
      const after = await win.locator('.card').boundingBox()
      return !!after && Math.abs(after.x - cardBeforeOverlay!.x) < 2 && Math.abs(after.y - cardBeforeOverlay!.y) < 2 &&
        Math.abs(after.width - cardBeforeOverlay!.width) < 2 && Math.abs(after.height - cardBeforeOverlay!.height) < 2
    }).toBe(true)
    await stubOpenDialog(live.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    const rootItem = win.getByRole('treeitem', { name: basename(root), exact: true })
    await expect(rootItem).toBeVisible()
    await expandTreeItem(win, basename(root))
    await expandTreeItem(win, 'docs')
    await activateTreeItem(win, 'A.md')
    await waitRendered(win)

    await showSidebar(win)
    await expect(win.locator('.folder-sidebar[data-overlay]')).toBeVisible()
    const separator = win.getByRole('separator', { name: 'Sidebar width' })
    await separator.focus()
    await win.keyboard.press('End')
    await expect(separator).toHaveAttribute('aria-valuenow', '420')
    await win.keyboard.press('Home')
    await expect(separator).toHaveAttribute('aria-valuenow', '180')
    await win.keyboard.press('ArrowRight')
    await expect(separator).toHaveAttribute('aria-valuenow', '196')
    await expect(win.getByRole('tree', { name: 'Files' })).toBeVisible()
    // The sidebar open over a Rendered card, a small folder expanded. Left out: axe's label-content-name-mismatch reads an
    // expanded folder's treeitem as its whole subtree (its role="group" of children) and so finds its aria-label, which
    // is its own row's name, short of the visible text. This pins that one rule on those two nodes (the root and docs).
    expect(await axe(win)).toEqual(['serious label-content-name-mismatch: .folder-root | div[aria-label="docs"]'])

    writeFileSync(join(root, 'docs', 'New.md'), '# New file\n')
    await win.getByRole('button', { name: `Refresh ${basename(root)}` }).click()
    await expect(win.getByRole('treeitem', { name: 'docs', exact: true })).toHaveAttribute('aria-expanded', 'true')
    await expect(win.getByRole('treeitem', { name: 'New.md', exact: true })).toBeVisible()

    await win.getByRole('button', { name: `Folder actions for ${basename(root)}` }).click()
    await win.getByRole('menuitem', { name: 'Remove from workspace', exact: true }).click()
    await expect(win.getByRole('treeitem', { name: basename(root), exact: true })).toHaveCount(0)
    await expect(win.locator('.card-name')).toHaveText('A.md')
    await expect(win.getByRole('heading', { name: 'Source A', exact: true })).toBeVisible()
    expect(live.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('a folder says how many names it can’t show, and a refresh counts them again', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'folder-skipped-'))
  // A \\?\ path writes a name Win32 would route to a device (aux) or trim (a trailing dot); the core skips both.
  const verbatim = (name: string) => writeFileSync('\\\\?\\' + join(root, name), name)
  writeFileSync(join(root, 'notes.md'), '# Notes\n')
  verbatim('aux.txt')
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const live = await launch({ hooks: true })
    l = live
    const { win } = live
    await showSidebar(win)
    await stubOpenDialog(live.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    const tree = win.getByRole('tree', { name: 'Files' })
    await expect(tree.getByRole('treeitem', { name: 'notes.md', exact: true })).toBeVisible()
    await expect(tree.getByText("1 name Typose can't show is hidden", { exact: true })).toBeVisible()
    expect(await axe(win)).toEqual(['serious label-content-name-mismatch: .folder-root']) // as in the refresh test above

    verbatim('trailing.')
    await win.getByRole('button', { name: `Refresh ${basename(root)}` }).click()
    await expect(tree.getByText("2 names Typose can't show are hidden", { exact: true })).toBeVisible()
    await expect(tree.getByRole('treeitem')).toHaveCount(2) // the root and notes.md
    expect(live.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('a .jsonc and an .ndjson file open from the sidebar in their lenses, and quick open lists them with their badges', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'folder-json-kinds-'))
  writeFileSync(join(root, 'settings.jsonc'), '// a comment\n{ "name": "typose", }\n')
  writeFileSync(join(root, 'events.ndjson'), '{"id":1}\n{"id":2}\n')
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const live = await launch({ hooks: true })
    l = live
    const { win } = live
    await showSidebar(win)
    await stubOpenDialog(live.app, root, 'folder-dialog')
    await win.getByRole('button', { name: /Add folder/ }).click()
    await expect(win.getByRole('treeitem', { name: 'settings.jsonc', exact: true })).toBeVisible()
    await win.keyboard.press('ControlOrMeta+O')
    const quick = win.getByRole('dialog', { name: 'Quick open' })
    await expect(quick.getByRole('option', { name: /settings\.jsonc/ })).toContainText('JSON')
    await expect(quick.getByRole('option', { name: /events\.ndjson/ })).toContainText('JSONL')
    await win.keyboard.press('Escape')
    await activateTreeItem(win, 'settings.jsonc')
    await expect(win.locator('.card-name')).toHaveText('settings.jsonc')
    await win.getByRole('tab', { name: 'Tree', exact: true }).click()
    await expect(win.locator('.tree-row').filter({ hasText: 'typose' })).toBeVisible() // parsed as JSONC: the comment and the trailing comma
    await activateTreeItem(win, 'events.ndjson')
    await expect(win.locator('.card-name')).toHaveText('events.ndjson')
    await expect(win.getByRole('tab', { name: 'Rows', exact: true })).toBeVisible()
    await expect(win.getByRole('dialog')).toHaveCount(0)
    expect(live.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})
