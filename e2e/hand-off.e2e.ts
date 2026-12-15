// Z79's hand-offs: Copy path, Show in Explorer and Open with…, from the card, the sidebar and the sheets.
// The test-hooks build records main's shell calls and program starts under TYPOSE_TEST_SHELL=record; the real shell and
// main's execFile are also replaced by ones that throw, so no test here can open Explorer, an Open-with dialog or an app.
import { type ElectronApplication, type Page, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { FIXTURES, axe, finish, fixture, launch, runCommand, stubOpenDialog, test, waitOpen } from './app'
import { OPEN_WITH } from './menu-fixture'
import { emptySession } from '../app/shared/session'

const SHOW = process.platform === 'darwin' ? 'Show in Finder' : process.platform === 'linux' ? 'Show in folder' : 'Show in Explorer'
const RECORD = { TYPOSE_TEST_SHELL: 'record' }
type Call = { action: 'show' | 'open'; path?: string; program?: string; args?: string[] }

/** What main records for Open with… on `path`: Windows' Open-with dialog through the system's rundll32; macOS's
 *  application chooser (the recorder answers Preview), then open -a; Linux's default app. */
const opened = (path: string): Call[] => process.platform === 'win32'
  ? [{ action: 'open', program: join(process.env.SystemRoot!, 'System32', 'rundll32.exe'), args: ['shell32.dll,OpenAs_RunDLL ' + path] }]
  : process.platform === 'darwin'
    ? [{ action: 'open', program: '/usr/bin/osascript', args: ['-e', 'POSIX path of (choose application as alias)'] },
        { action: 'open', program: '/usr/bin/open', args: ['-a', '/Applications/Preview.app/', path] }]
    : [{ action: 'open', path }]

/** Main's recorded hand-offs. Reaching the real shell, or starting a program, throws, so a missed recorder fails rather
 *  than launching. Main's bundle calls execFile through the module object, so replacing it there takes. */
async function shellCalls(app: ElectronApplication): Promise<() => Promise<Call[]>> {
  await app.evaluate(({ shell }) => {
    shell.openPath = () => Promise.reject(new Error('the real shell was reached'))
    shell.showItemInFolder = () => { throw new Error('the real shell was reached') }
    Object.assign(process.getBuiltinModule('node:child_process'), { execFile: () => { throw new Error('a real program was started') } })
  })
  return () => app.evaluate(() => (globalThis as { typoseShellCalls?: Call[] }).typoseShellCalls ?? [])
}

/** Copy path writes through navigator.clipboard; record it in the page instead of the shared OS clipboard. */
async function copies(win: Page): Promise<() => Promise<string[]>> {
  await win.evaluate(() => {
    const state = window as unknown as { copied: string[] }
    state.copied = []
    navigator.clipboard.writeText = async (text: string) => { state.copied.push(text) }
  })
  return () => win.evaluate(() => (window as unknown as { copied: string[] }).copied)
}

/**
 * A bridge call from page script during a real click, as an injected control could make one: the gesture is the user's,
 * the subject is whatever the page chose. Returns main's answer.
 */
async function viaGesture(win: Page, action: 'showInFolder' | 'openWithDefault' | 'openWarned', subject: unknown): Promise<unknown> {
  await win.evaluate(([action, subject]) => {
    let probe = document.getElementById('handoff-probe')
    if (!probe) {
      probe = Object.assign(document.createElement('button'), { id: 'handoff-probe', textContent: 'probe' })
      probe.dataset.handoff = 'true'
      probe.style.cssText = 'position:fixed;left:0;bottom:0;z-index:2147483647'
      document.body.append(probe)
    }
    const state = window as unknown as { typose: Record<string, (subject: unknown) => Promise<unknown>>; probed?: Promise<unknown> }
    probe.onclick = () => { state.probed = state.typose[action as string](subject) }
  }, [action, subject] as const)
  await win.locator('#handoff-probe').click()
  return win.evaluate(() => (window as unknown as { probed: Promise<unknown> }).probed)
}

const notice = (win: Page) => win.locator('.reader-card .banner[role="status"]')
const MEDIA_ONLY = 'Typose only hands off documents and media. You can show the file in its folder instead.'
const NEEDS_WARNING = 'HTML, SVG and XML files can run scripts · Typose hands them off only after a warning'
const GESTURE = 'Hand-offs need a click or key press on a Typose control'
async function fileAction(win: Page, name: string): Promise<void> {
  await win.getByRole('button', { name: 'File actions', exact: true }).click()
  await win.getByRole('menuitem', { name, exact: true }).click()
}

/** The real folder picker never opens: main's handler answers `selected`. */
async function addFolder(app: ElectronApplication, win: Page, selected: string): Promise<void> {
  await stubOpenDialog(app, selected, 'folder-dialog')
  await win.getByRole('button', { name: 'Show sidebar', exact: true }).click()
  await win.getByRole('button', { name: /Add folder/ }).click()
  await expect(win.getByRole('treeitem', { name: basename(selected), exact: true })).toBeVisible()
}

test('the card menu copies the path, shows the file and opens it, each through one recorded call', async () => {
  const file = fixture('handoff-notes.txt', 'notes\n')
  const l = await launch({ hooks: true, file, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await waitOpen(win)
  const copied = await copies(win)
  await fileAction(win, 'Copy path')
  await expect.poll(copied).toEqual([file])
  await expect(notice(win)).toHaveCount(0) // a copy that worked says nothing
  await fileAction(win, SHOW)
  await expect.poll(calls).toEqual([{ action: 'show', path: file }])
  await fileAction(win, OPEN_WITH)
  await expect.poll(calls).toEqual([{ action: 'show', path: file }, ...opened(file)])
  // The keyboard reaches it: Enter opens the menu on its first item, Escape closes it back to the button.
  await win.getByRole('button', { name: 'File actions', exact: true }).focus()
  await win.keyboard.press('Enter')
  await expect(win.getByRole('menuitem', { name: 'Copy path', exact: true })).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'File actions', exact: true })).toBeFocused()
  // Enter on a hand-off item is a gesture too.
  await win.keyboard.press('Enter')
  await win.keyboard.press('ArrowDown')
  await expect(win.getByRole('menuitem', { name: SHOW, exact: true })).toBeFocused()
  await win.keyboard.press('Enter')
  await expect.poll(calls).toEqual([{ action: 'show', path: file }, ...opened(file), { action: 'show', path: file }])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a hand-off from page script without a user gesture is refused, and a trusted click still works', async () => {
  const file = fixture('handoff-gesture.txt', 'gesture\n')
  const l = await launch({ hooks: true, file, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await waitOpen(win)
  const results = await win.evaluate(async () => {
    const api = (window as unknown as { typose: Record<'showInFolder' | 'openWithDefault', (subject: unknown) => Promise<unknown>> }).typose
    // Page-made events are untrusted, so even a press on a marked control arms nothing.
    const control = Object.assign(document.createElement('div'), { tabIndex: 0 })
    control.dataset.handoff = 'true'
    document.body.append(control)
    control.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
    control.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    return [await api.showInFolder({ session: 1, doc: 1, gen: 1 }), await api.openWithDefault({ session: 1, doc: 1, gen: 1 })]
  })
  expect(results).toEqual([{ ok: false, reason: 'Hand-offs need a click or key press on a Typose control' }, { ok: false, reason: 'Hand-offs need a click or key press on a Typose control' }])
  expect(await calls()).toEqual([])
  await fileAction(win, SHOW)
  await expect.poll(calls).toEqual([{ action: 'show', path: file }])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Open with… hands off only documents and media: .jnlp and a trailing \\. are refused', async () => {
  const jnlp = fixture('rv-never.jnlp', '<jnlp codebase="https://example.invalid/"></jnlp>\n')
  const l = await launch({ hooks: true, file: jnlp, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await waitOpen(win)
  await fileAction(win, OPEN_WITH)
  await expect(notice(win)).toHaveText(MEDIA_ONLY)
  if (process.platform === 'win32') {
    // `trailing.bat\.` is Windows path semantics: elsewhere it names no file, and the core's open throws. The core opens
    // any path the page names (pre-existing), so on Windows a page can hold it: main refuses its shape.
    const bat = fixture('trailing.bat', '@echo off\n')
    const held = await win.evaluate((path) => (window as unknown as { typoseTest: { core: { call(method: string, params: object): Promise<unknown> } } })
      .typoseTest.core.call('open', { path, count: 1, bytes: 100 }), bat + '\\.') as { doc: number; gen: number }
    expect(await viaGesture(win, 'openWithDefault', { session: 1, doc: held.doc, gen: held.gen })).toEqual({ ok: false, reason: 'Typose hands off only plain file paths' })
    expect(await viaGesture(win, 'showInFolder', { session: 1, doc: held.doc, gen: held.gen })).toEqual({ ok: false, reason: 'Typose hands off only plain file paths' })
  }
  expect(await calls()).toEqual([])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a binary file a second instance hands over opens with Open with…', async () => {
  const file = fixture('second-report.csv', Buffer.from('id,amount\n1,\0\0\x01\n', 'latin1'))
  const l = await launch({ hooks: true, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await expect(win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  // Electron's second-instance event, as a second launch would raise it (the dev layout's argv: electron, app, file).
  await l.app.evaluate(({ app }, path) => app.emit('second-instance', {}, [], process.cwd(), { argv: [process.execPath, '.', path], cwd: process.cwd() }), file)
  const message = win.locator('.card-message')
  await expect(message.locator('p').first()).toHaveText('Binary file · not shown')
  await message.getByRole('button', { name: OPEN_WITH, exact: true }).click()
  await expect.poll(calls).toEqual(opened(file))
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Open with… refuses programs, scripts and shortcuts with a message, and Show still works', async () => {
  const bat = fixture('setup.bat', '@echo off\necho hi\n')
  const ps1 = fixture('run.ps1', 'Write-Output hi\n')
  const lnk = fixture('Tool.lnk', Buffer.from('L\0\0\0\x01\x14\x02\0', 'latin1'))
  const l = await launch({ hooks: true, file: [bat, ps1, lnk], env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  for (const name of ['setup.bat', 'run.ps1']) {
    await win.getByRole('tab', { name, exact: true }).click()
    await waitOpen(win)
    await fileAction(win, OPEN_WITH)
    await expect(notice(win)).toHaveText('Typose won’t open programs or scripts · show the file in its folder instead')
    expect(await calls()).toEqual([])
  }
  await win.getByRole('tab', { name: 'Tool.lnk', exact: true }).click()
  await expect(win.locator('.card-message')).toContainText('Binary file · not shown')
  await win.getByRole('button', { name: OPEN_WITH, exact: true }).click()
  await expect(notice(win)).toHaveText('Typose won’t open programs or scripts · show the file in its folder instead')
  await win.getByRole('button', { name: SHOW, exact: true }).click()
  await expect.poll(calls).toEqual([{ action: 'show', path: lnk }])
  // The page's bridge, called with the path main handed it during a real click, gets the same refusal: main decides.
  expect(await viaGesture(win, 'openWithDefault', { path: lnk })).toEqual({ ok: false, reason: 'Typose won’t open programs or scripts · show the file in its folder instead' })
  expect(await calls()).toEqual([{ action: 'show', path: lnk }])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the bridge refuses paths Typose never held, other sessions’ documents, and network and device paths', async () => {
  const held = fixture('handoff-held.txt', 'held\n')
  const elsewhere = fixture('handoff-elsewhere.txt', 'never opened\n')
  // Windows' device namespace is the \\?\ prefix; POSIX refuses any path with two leading slashes as network or device. A launch's
  // argv is resolved first, which collapses a leading `//` on POSIX, so there the page is sent the path as it is.
  const windows = process.platform === 'win32'
  const device = (windows ? '\\\\?\\' : '/') + fixture('handoff-device.txt', 'device path\n')
  const l = await launch({ hooks: true, file: windows ? [held, device] : held, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  if (!windows) {
    await expect(win.getByRole('tab')).toHaveCount(1) // the page is listening once the launch's file has a tab
    await (await l.app.browserWindow(l.win)).evaluate((w, path) => w.webContents.send('open-path', path), device)
  }
  await expect(win.getByRole('tab')).toHaveCount(2)
  // Each call carries a real click's gesture, so what refuses it is the subject.
  const results: unknown[] = []
  for (const subject of [{ path: elsewhere }, { path: 'C:\\Windows\\notepad.exe' }, { path: '\\\\example.invalid\\share\\x.txt' }, { path: '//example.invalid/share/x.txt' },
    { path: held.toUpperCase() }, held, [held], null, { session: 1, doc: 999, gen: 1 }, { session: 999, doc: 1, gen: 1 }, { session: 1, doc: 1, gen: 999 },
    { session: 1, doc: 1, gen: 1, href: '..\\..\\Windows\\notepad.exe' }, { entry: { session: 1, root: '1', node: '0' } }])
    for (const action of ['showInFolder', 'openWithDefault'] as const) results.push(await viaGesture(win, action, subject))
  expect(results.every((r) => (r as { ok: boolean }).ok === false), JSON.stringify(results)).toBe(true)
  expect(await viaGesture(win, 'showInFolder', { path: held })).toEqual({ ok: true }) // the control: the probe's gesture is accepted
  expect(await calls()).toEqual([{ action: 'show', path: held }])
  await l.app.evaluate(() => { (globalThis as { typoseShellCalls?: unknown[] }).typoseShellCalls!.length = 0 })
  // A network path never gets as far as the OS even when main handed it to the page: `\\?\` is refused at main.
  await win.getByRole('tab', { name: 'handoff-device.txt', exact: true }).click()
  await fileAction(win, SHOW)
  await expect(notice(win)).toHaveText('Typose doesn’t hand off network or device paths')
  expect(await calls()).toEqual([])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a binary file shows why, with Open with… and Show in folder, and axe finds nothing', async () => {
  const file = fixture('q3-report.csv', Buffer.from('id,amount\n1,\0\0\x01\x02\n', 'latin1'))
  const l = await launch({ hooks: true, file, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  const message = win.locator('.card-message')
  await expect(message.locator('p')).toHaveText(['Binary file · not shown', 'It has a .csv name but contains NUL bytes in the first 8 KB.'])
  await expect(message.getByRole('button')).toHaveText([OPEN_WITH, SHOW])
  expect(await axe(win)).toEqual([])
  await message.getByRole('button', { name: SHOW, exact: true }).click()
  await message.getByRole('button', { name: OPEN_WITH, exact: true }).click()
  await expect.poll(calls).toEqual([{ action: 'show', path: file }, ...opened(file)])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the sidebar: an unsupported file opens its sheet, a program its executable sheet, and file rows have a menu', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'handoff-folder-'))
  writeFileSync(join(root, 'cover.png'), 'not really a png')
  writeFileSync(join(root, 'tool.exe'), 'not really a program')
  writeFileSync(join(root, 'readme.md'), '# Readme\n')
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ hooks: true, env: RECORD })
    const { win } = l
    const calls = await shellCalls(l.app)
    await addFolder(l.app, win, root)
    const cover = win.getByRole('treeitem', { name: 'cover.png', exact: true })
    await cover.locator('.folder-row').click()
    const sheet = win.getByRole('dialog', { name: 'Typose doesn\'t show PNG files' })
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('code')).toHaveText(join(root, 'cover.png'))
    await expect(sheet).toContainText('You can open it in another app, or show it in its folder.')
    await expect(sheet.getByRole('button')).toHaveText(['Cancel', OPEN_WITH, SHOW])
    await expect(sheet.getByRole('button', { name: SHOW })).toBeFocused()
    expect(await axe(win)).toEqual([])
    await win.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(cover).toBeFocused()
    await cover.locator('.folder-row').click()
    await sheet.getByRole('button', { name: OPEN_WITH }).click()
    await expect(sheet).toHaveCount(0)
    await expect.poll(calls).toEqual(opened(join(root, 'cover.png')))

    await win.getByRole('treeitem', { name: 'tool.exe', exact: true }).locator('.folder-row').click()
    const program = win.getByRole('dialog', { name: 'Typose won\'t run tool.exe' })
    await expect(program).toContainText('Scripts and programs are never launched from Typose. You can show the file in its folder instead.')
    await expect(program.getByRole('button')).toHaveText(['Cancel', SHOW])
    await program.getByRole('button', { name: 'Cancel' }).click()
    await expect(program).toHaveCount(0)

    // The row's menu, from the keyboard: Shift+F10 opens it on its first item.
    const copied = await copies(win)
    await cover.focus()
    await win.keyboard.press('Shift+F10')
    const menu = win.getByRole('menu', { name: 'Actions for cover.png' })
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy path', SHOW, OPEN_WITH])
    await expect(menu.getByRole('menuitem', { name: 'Copy path' })).toBeFocused()
    expect(await axe(win)).toEqual([])
    await win.keyboard.press('Enter')
    await expect.poll(copied).toEqual([join(root, 'cover.png')])
    await expect(cover).toBeFocused()
    await win.getByRole('treeitem', { name: 'tool.exe', exact: true }).locator('.folder-row').click({ button: 'right' })
    await win.getByRole('menuitem', { name: SHOW }).click()
    await win.getByRole('treeitem', { name: 'tool.exe', exact: true }).locator('.folder-row').click({ button: 'right' })
    await win.getByRole('menuitem', { name: OPEN_WITH }).click()
    await expect(notice(win)).toHaveText('Typose won’t open programs or scripts · show the file in its folder instead')
    await expect.poll(calls).toEqual([...opened(join(root, 'cover.png')), { action: 'show', path: join(root, 'tool.exe') }])
    expect(l.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('the sidebar: a folder row’s menu has Copy path and Show in Explorer, a root’s also Refresh and Remove', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const base = mkdtempSync(join(FIXTURES, 'handoff-folders-'))
  // A folder named like an archive, so that only the folder check refuses it for Open with….
  const root = join(base, 'album.zip')
  mkdirSync(join(root, 'drafts'), { recursive: true })
  writeFileSync(join(root, 'drafts', 'plan.md'), '# Plan\n')
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ hooks: true, env: RECORD })
    const { win } = l
    const calls = await shellCalls(l.app)
    await addFolder(l.app, win, root)
    const copied = await copies(win)
    // A folder's menu by mouse: no Open with…, which is for files.
    const drafts = win.getByRole('treeitem', { name: 'drafts', exact: true })
    await drafts.locator('.folder-row').first().click({ button: 'right' })
    const draftsMenu = win.getByRole('menu', { name: 'Actions for drafts' })
    await expect(draftsMenu.getByRole('menuitem')).toHaveText(['Copy path', SHOW])
    await expect(draftsMenu.getByRole('menuitem', { name: 'Copy path' })).toBeFocused()
    expect(await axe(win)).toEqual([])
    await draftsMenu.getByRole('menuitem', { name: 'Copy path' }).click()
    await expect.poll(copied).toEqual([join(root, 'drafts')])
    // And by keyboard: Shift+F10 on the focused row, then Show in Explorer, which goes back to the row.
    await drafts.focus()
    await win.keyboard.press('Shift+F10')
    await expect(draftsMenu.getByRole('menuitem', { name: 'Copy path' })).toBeFocused()
    await win.keyboard.press('ArrowDown')
    await expect(draftsMenu.getByRole('menuitem', { name: SHOW })).toBeFocused()
    await win.keyboard.press('Enter')
    await expect.poll(calls).toEqual([{ action: 'show', path: join(root, 'drafts') }])
    await expect(drafts).toBeFocused()
    // A root's menu holds the same two, then Refresh and Remove from workspace.
    const top = win.getByRole('treeitem', { name: basename(root), exact: true })
    await top.focus()
    await win.keyboard.press('Shift+F10')
    const rootMenu = win.getByRole('menu', { name: 'Actions for ' + basename(root) })
    await expect(rootMenu.getByRole('menuitem')).toHaveText(['Copy path', SHOW, 'Refresh', 'Remove from workspace'])
    expect(await axe(win)).toEqual([])
    await win.keyboard.press('Enter')
    await expect.poll(copied).toEqual([join(root, 'drafts'), root])
    await top.locator('.folder-row').first().click({ button: 'right' })
    await rootMenu.getByRole('menuitem', { name: SHOW }).click()
    await expect.poll(calls).toEqual([{ action: 'show', path: join(root, 'drafts') }, { action: 'show', path: root }])
    // Open with… refuses a folder even when the page asks for one with a real click.
    expect(await viaGesture(win, 'openWithDefault', { entry: { session: 1, root: '1', node: '0' } }))
      .toEqual({ ok: false, reason: `${OPEN_WITH} opens files, not folders` })
    expect(await calls()).toHaveLength(2)
    await top.locator('.folder-row').first().click({ button: 'right' })
    await rootMenu.getByRole('menuitem', { name: 'Remove from workspace' }).click()
    await expect(top).toHaveCount(0)
    await expect(win.getByRole('button', { name: '+ Add folder…', exact: true })).toBeFocused() // no root left to take it
    expect(l.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(base, { recursive: true, force: true }) }
  }
})

test('the sidebar: a root the core doesn’t hold has no Show in Explorer, and Remove sends the focus to the next root', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  // Restored roots the core never holds: a share, which a launch never touches (no connection goes to this address
  // anyway), and a folder that is gone. A whole drive is left to folders.test.ts: adding one would list a real drive.
  const share = String.raw`\\example.invalid\typose-probe-no-such-share`
  const userData = mkdtempSync(join(tmpdir(), 'typose-handoff-roots-'))
  const gone = join(userData, 'gone-root')
  writeFileSync(join(userData, 'session.json'), JSON.stringify({ ...emptySession(), roots: [share, gone], sidebar: { open: true, width: 240 } }))
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ userData, hooks: true, env: RECORD })
    const { win } = l
    const calls = await shellCalls(l.app)
    const network = win.getByRole('treeitem', { name: 'typose-probe-no-such-share', exact: true })
    const missing = win.getByRole('treeitem', { name: 'gone-root', exact: true })
    await expect(missing).toContainText('Folder not found', { timeout: 30_000 })
    await expect(network).toContainText('Network folder · not opened at launch')
    const copied = await copies(win)
    for (const [row, path] of [[network, share], [missing, gone]] as const) {
      await row.focus()
      await win.keyboard.press('Shift+F10')
      const menu = win.getByRole('menu', { name: 'Actions for ' + basename(path) })
      await expect(menu.getByRole('menuitem')).toHaveText(['Copy path', 'Refresh', 'Remove from workspace'])
      await win.keyboard.press('Enter')
      await expect(row).toBeFocused()
    }
    await expect.poll(copied).toEqual([share, gone])
    // Remove from the row's menu, then from the ⋯ button: each time the focus moves on, not to the document.
    await network.locator('.folder-row').first().click({ button: 'right' })
    await win.getByRole('menuitem', { name: 'Remove from workspace' }).click()
    await expect(network).toHaveCount(0)
    await expect(missing).toBeFocused()
    await win.getByRole('button', { name: 'Folder actions for gone-root', exact: true }).click()
    await win.getByRole('menuitem', { name: 'Remove from workspace' }).click()
    await expect(missing).toHaveCount(0)
    await expect(win.getByRole('button', { name: '+ Add folder…', exact: true })).toBeFocused()
    expect(await calls()).toEqual([])
    expect(l.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(userData, { recursive: true, force: true }) }
  }
})

test('a Rendered link to a script shows the executable sheet, never opens it, and Show reveals it', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const script = fixture('setup.bat', '@echo off\n')
  const source = fixture('handoff-links.md', '# Kit\n\nRun [the installer](setup.bat) first.\n')
  const l = await launch({ hooks: true, file: source, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  const link = win.getByRole('link', { name: 'the installer', exact: true })
  await link.click()
  const sheet = win.getByRole('dialog', { name: 'Typose won\'t run setup.bat' })
  await expect(sheet).toContainText('Scripts and programs are never launched from a link. You can show the file in its folder instead.')
  await expect(sheet.locator('code')).toHaveText(script)
  await expect(sheet.getByRole('button')).toHaveText(['Cancel', SHOW])
  expect(await axe(win)).toEqual([])
  await win.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(link).toBeFocused()
  await link.click()
  await sheet.getByRole('button', { name: SHOW }).click()
  await expect.poll(calls).toEqual([{ action: 'show', path: script }])
  await expect(win.getByRole('dialog', { name: 'Link preview' })).toHaveCount(0)
  await expect(win.locator('.card-name')).toHaveText('handoff-links.md')
  // Only a program the document actually links to: an unlinked target is refused even with a real gesture.
  for (const href of ['other.bat', '..\\..\\Windows\\notepad.exe'])
    expect(await viaGesture(win, 'showInFolder', { session: 1, doc: 1, gen: 1, href, target: href }), href).toMatchObject({ ok: false })
  expect(await viaGesture(win, 'showInFolder', { session: 1, doc: 1, gen: 1, href: 'setup.bat' })).toEqual({ ok: true })
  expect(await calls()).toEqual([{ action: 'show', path: script }, { action: 'show', path: script }])
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('a Rendered link opens what the sidebar opens, a script as text, offers the sheet for another file, and opens a heading link\'s file', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  const pdf = fixture('linked-manual.pdf', '%PDF-1.4 synthetic\n')
  fixture('linked-data.json', '{ "linked": true }\n')
  fixture('linked-run.ps1', 'Write-Output linked\n')
  fixture('linked-other.md', '# Other\n\n## Install\n')
  const source = fixture('handoff-open-rule.md', '# Kit\n\n[Data](linked-data.json) [Run](linked-run.ps1) [Manual](linked-manual.pdf) [Install](linked-other.md#install)\n')
  const l = await launch({ hooks: true, file: source, env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  const preview = win.getByRole('dialog', { name: 'Link preview' })
  await win.getByRole('link', { name: 'Data', exact: true }).click()
  await expect(preview.locator('.card-name')).toHaveText('linked-data.json')
  // The file shows in Raw, then in Tree, which takes the focus from Raw: the preview hears Escape where its focus is.
  await expect(preview.locator('.structured-view')).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await win.getByRole('link', { name: 'Run', exact: true }).click()
  await expect(preview.locator('.card-name')).toHaveText('linked-run.ps1')
  await expect(preview.locator('.vl-row .text').first()).toHaveText('Write-Output linked')
  await win.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  const manual = win.getByRole('link', { name: 'Manual', exact: true })
  await manual.click()
  const sheet = win.getByRole('dialog', { name: 'Typose doesn\'t show PDF files' })
  await expect(sheet.locator('code')).toHaveText(pdf)
  await expect(sheet.getByRole('button')).toHaveText(['Cancel', OPEN_WITH, SHOW])
  await sheet.getByRole('button', { name: SHOW }).click()
  await manual.click()
  await sheet.getByRole('button', { name: OPEN_WITH }).click()
  await expect.poll(calls).toEqual([{ action: 'show', path: pdf }, ...opened(pdf)])
  await expect(preview).toHaveCount(0)
  await win.getByRole('link', { name: 'Install', exact: true }).click()
  await expect(preview.locator('.card-name')).toHaveText('linked-other.md')
  await expect(notice(win)).toHaveText('Typose doesn\'t jump to a heading in another file yet')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('an HTML or SVG file is handed off only from its warning sheet: the card menu, the command and the binary card', async () => {
  const html = fixture('warned-page.html', '<p>synthetic</p>\n')
  const svg = fixture('warned-icon.svg', Buffer.from('<svg>\0\0</svg>\n', 'latin1'))
  const l = await launch({ hooks: true, file: [html, svg], env: RECORD })
  const { win } = l
  const calls = await shellCalls(l.app)
  await win.getByRole('tab', { name: 'warned-page.html', exact: true }).click()
  await waitOpen(win)
  // The card's File actions menu: the path, the type and what it can do, with the focus on Show; Cancel hands off nothing.
  await fileAction(win, OPEN_WITH)
  const page = win.getByRole('dialog', { name: 'Open warned-page.html in another app?' })
  await expect(page).toContainText('HTML files can run scripts in the app that opens them, outside Typose\'s protections.')
  // The press that opened the sheet armed a plain token, spent as the sheet appeared: page script can't use it now.
  expect(await win.evaluate(path => (window as unknown as { typose: { openWithDefault(subject: unknown): Promise<unknown> } }).typose
    .openWithDefault({ path }), html)).toEqual({ ok: false, reason: GESTURE })
  await expect(page.locator('code')).toHaveText(html)
  await expect(page.getByRole('button')).toHaveText(['Cancel', OPEN_WITH, SHOW])
  await expect(page.getByRole('button', { name: SHOW })).toBeFocused()
  expect(await axe(win)).toEqual([])
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveCount(0)
  expect(await calls()).toEqual([])
  // The command: the same sheet. Cancel puts the focus on the file's tab, the palette that opened the sheet being gone.
  await runCommand(win, OPEN_WITH)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveCount(0)
  await expect(win.getByRole('tab', { name: 'warned-page.html', exact: true })).toBeFocused()
  // Its Open with… hands the file off through the warning's action.
  await runCommand(win, OPEN_WITH)
  await page.getByRole('button', { name: OPEN_WITH }).click()
  await expect(page).toHaveCount(0)
  await expect.poll(calls).toEqual(opened(html))
  // The binary card's Open with…: the sheet again, its button pressed with Enter, then with Space.
  await win.getByRole('tab', { name: 'warned-icon.svg', exact: true }).click()
  const message = win.locator('.card-message')
  await expect(message.locator('p').first()).toHaveText('Binary file · not shown')
  const icon = win.getByRole('dialog', { name: 'Open warned-icon.svg in another app?' })
  for (const key of ['Enter', 'Space']) {
    await message.getByRole('button', { name: OPEN_WITH, exact: true }).click()
    await expect(icon).toContainText('SVG files can run scripts')
    await win.keyboard.press('Shift+Tab')
    await expect(icon.getByRole('button', { name: OPEN_WITH })).toBeFocused()
    await win.keyboard.press(key)
    await expect(icon).toHaveCount(0)
  }
  await expect.poll(calls).toEqual([...opened(html), ...opened(svg), ...opened(svg)])
  // Main is the gate: with a real click on another control, plain Open with… is refused for the file, and so is the
  // warning's action, which only a press on the sheet's own button arms.
  expect(await viaGesture(win, 'openWithDefault', { path: html })).toEqual({ ok: false, reason: NEEDS_WARNING })
  expect(await viaGesture(win, 'openWarned', { path: html })).toEqual({ ok: false, reason: GESTURE })
  expect(await calls()).toHaveLength(3 * opened(html).length)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the sidebar and a link reach the warning sheet: an SVG row, an HTML row’s menu, and a link clicked three ways; a junction named as Markdown says why', async () => {
  test.skip(process.platform !== 'win32', 'folder browsing is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'warned-folder-'))
  writeFileSync(join(root, 'page.html'), '<p>synthetic</p>\n')
  writeFileSync(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  writeFileSync(join(root, 'notes.md'), '# Notes\n\nSee [the icon](icon.svg).\n')
  mkdirSync(join(root, 'elsewhere'))
  symlinkSync(join(root, 'elsewhere'), join(root, 'linked.md'), 'junction') // as an online-only file, refused by its attributes
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ hooks: true, file: join(root, 'notes.md'), env: RECORD })
    const { win } = l
    const calls = await shellCalls(l.app)
    await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
    await addFolder(l.app, win, root)
    // An SVG row opens the hand-off sheet, which is the warning; Cancel hands off nothing.
    await win.getByRole('treeitem', { name: 'icon.svg', exact: true }).locator('.folder-row').click()
    const icon = win.getByRole('dialog', { name: 'Open icon.svg in another app?' })
    await expect(icon.locator('code')).toHaveText(join(root, 'icon.svg'))
    await expect(icon.getByRole('button')).toHaveText(['Cancel', OPEN_WITH, SHOW])
    await icon.getByRole('button', { name: 'Cancel' }).click()
    await expect(icon).toHaveCount(0)
    expect(await calls()).toEqual([])
    // A type Typose shows, refused for what the entry is: the sheet says so, not that Typose doesn't show Markdown. A
    // link is handed off nowhere.
    await win.getByRole('treeitem', { name: 'linked.md', exact: true }).locator('.folder-row').click()
    const linked = win.getByRole('dialog', { name: 'linked.md is stored online only, or is a link' })
    await expect(linked).toContainText('Typose doesn\'t open a file stored online only, or a symbolic link or junction. If it\'s stored online only, you can open it in another app, or show it in its folder. Typose doesn\'t hand off a link.')
    await expect(linked.getByRole('button')).toHaveText(['Cancel', OPEN_WITH, SHOW])
    await linked.getByRole('button', { name: SHOW }).click()
    await expect(linked).toHaveCount(0)
    await expect(notice(win)).toHaveText('Typose doesn’t hand off a file reached through a symbolic link or junction')
    await expect(win.getByRole('treeitem', { name: 'linked.md', exact: true })).toBeFocused()
    expect(await calls()).toEqual([])
    // An HTML row's menu: its Open with… shows the warning, whose Open with… hands the file off.
    await win.getByRole('treeitem', { name: 'page.html', exact: true }).locator('.folder-row').click({ button: 'right' })
    await win.getByRole('menuitem', { name: OPEN_WITH }).click()
    const page = win.getByRole('dialog', { name: 'Open page.html in another app?' })
    await expect(page).toContainText('HTML files can run scripts')
    await page.getByRole('button', { name: OPEN_WITH }).click()
    await expect(page).toHaveCount(0)
    await expect(win.getByRole('treeitem', { name: 'page.html', exact: true })).toBeFocused() // the menu that opened it is gone
    await expect.poll(calls).toEqual(opened(join(root, 'page.html')))
    // A link to the SVG file, clicked, Ctrl+clicked and Shift+clicked: the warning each time.
    const link = win.getByRole('link', { name: 'the icon', exact: true })
    for (const modifiers of [[], ['ControlOrMeta'], ['Shift']] as const) {
      await link.click({ modifiers: [...modifiers] })
      await expect(icon).toContainText('SVG files can run scripts')
      await win.keyboard.press('Escape')
      await expect(icon).toHaveCount(0)
    }
    await link.click()
    await icon.getByRole('button', { name: OPEN_WITH }).click()
    await expect.poll(calls).toEqual([...opened(join(root, 'page.html')), ...opened(join(root, 'icon.svg'))])
    expect(l.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('a link whose path runs through a junction is handed off nowhere, and the same file by its own path is', async () => {
  test.skip(process.platform !== 'win32', 'local capability backend is currently Windows-only')
  mkdirSync(FIXTURES, { recursive: true })
  const root = mkdtempSync(join(FIXTURES, 'junction-kit-'))
  const pdf = join(root, 'real', 'manual.pdf')
  mkdirSync(join(root, 'real'))
  writeFileSync(pdf, '%PDF-1.4 synthetic\n')
  // A junction needs no Developer Mode; a symbolic link does, and is tried only where the account may make one (CI's
  // runners can). Main looks for both the same way, with lstat.
  symlinkSync(join(root, 'real'), join(root, 'via'), 'junction')
  const links = ['via']
  try { symlinkSync(join(root, 'real'), join(root, 'sym'), 'dir'); links.push('sym') } catch (e) { if ((e as { code?: string }).code !== 'EPERM') throw e }
  writeFileSync(join(root, 'notes.md'), '# Kit\n\n[Through via](via/manual.pdf) [Through sym](sym/manual.pdf) [Direct](real/manual.pdf)\n')
  let l: Awaited<ReturnType<typeof launch>> | undefined
  try {
    l = await launch({ hooks: true, file: join(root, 'notes.md'), env: RECORD })
    const { win } = l
    const calls = await shellCalls(l.app)
    await expect(win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
    const sheet = win.getByRole('dialog', { name: 'Typose doesn\'t show PDF files' })
    for (const link of links)
      for (const button of [OPEN_WITH, SHOW]) {
        await win.getByRole('link', { name: 'Through ' + link, exact: true }).click()
        await expect(sheet.locator('code')).toHaveText(join(root, link, 'manual.pdf'))
        await sheet.getByRole('button', { name: button }).click()
        await expect(notice(win)).toHaveText('Typose doesn’t hand off a file reached through a symbolic link or junction')
      }
    expect(await calls()).toEqual([])
    await win.getByRole('link', { name: 'Direct', exact: true }).click()
    await sheet.getByRole('button', { name: OPEN_WITH }).click()
    await expect.poll(calls).toEqual(opened(pdf))
    expect(l.pageErrors).toEqual([])
  } finally {
    try { if (l) await finish(l) } finally { rmSync(root, { recursive: true, force: true }) }
  }
})
