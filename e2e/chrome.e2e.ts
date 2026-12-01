import { MENU_ROWS } from './menu-fixture'
// Plan PR 7's title bars and menus (brief §3.1, §3.2; spec §9): WCO on Windows, the traffic lights on macOS, the menu
// bar, and Electron's default menu gone.
import { type Page, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Launched, finish, fixture, launch, lifecycle, menuCommand, osFocus, pressAsOS, recordClipboard, stubOpenDialog, test, waitOpen } from './app'
import { HT, doubleClickMessage, hitTest, reaches, realMouse } from './win32'

const MAC = process.platform === 'darwin'
const EXIT = process.platform === 'linux' ? 'Quit' : 'Exit' // brief §3.2
const center = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
/** A menu bar's name, and the menu it opens. */
const named = (win: Page, menu: string) => win.getByRole('menubar').getByRole('menuitem', { name: menu, exact: true })
const opened = (win: Page, menu: string) => win.getByRole('menu', { name: menu, exact: true })
/** A menu's rows as shown, without their shortcuts, '|' for a separator. */
const rows = (win: Page, menu: string) => opened(win, menu).locator('[role="menuitem"], [role="separator"]')
  .evaluateAll((els) => els.map((el) => el.getAttribute('role') === 'separator' ? '|' : el.firstChild?.textContent ?? ''))

/**
 * A Windows launch at a known place on the work area, 900 × 600 and above every other window (so real input lands
 * on the bar), with points on its bar: the Start page button, the title, empty bar between the sidebar toggle and the
 * title, File, and the three caption buttons, which share what WCO's title-bar area leaves at the right.
 */
async function placed() {
  const l = await launch()
  const { app, win } = l
  await expect(win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  await app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]
    const area = screen.getPrimaryDisplay().workArea
    w.setBounds({ x: area.x + 40, y: area.y + 40, width: 900, height: 600 })
    w.setAlwaysOnTop(true)
  })
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)
  await expect.poll(() => win.evaluate(() => innerWidth)).toBe(900)
  const overlay = await win.evaluate(() => (navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay.getTitlebarAreaRect().toJSON() as DOMRect)
  const button = (900 - overlay.x - overlay.width) / 3
  const y = overlay.height / 2
  const title = center((await win.locator('.title').boundingBox())!)
  const toggle = (await win.locator('.sidebar-toggle').boundingBox())!
  const points = {
    start: center((await win.getByRole('button', { name: 'Start page', exact: true }).boundingBox())!),
    title,
    bar: { x: (toggle.x + toggle.width + title.x) / 2, y },
    menu: center((await named(win, 'File').boundingBox())!),
    minimize: { x: 900 - 2.5 * button, y },
    maximize: { x: 900 - 1.5 * button, y },
    close: { x: 900 - 0.5 * button, y }
  }
  return { l, overlay, points }
}

const maximized = (l: Launched) => l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())

test('Windows: the bar is the window’s caption except its controls, the caption buttons are WCO’s, and a double click on the bar maximizes', async () => {
  test.skip(process.platform !== 'win32', 'WCO is the Windows title bar (spec §9)')
  const { l, overlay, points: p } = await placed()
  const { app, win } = l
  expect(overlay.height).toBe(40) // WCO at 40 logical px
  // What Windows asks before every mouse event. HTCAPTION drags the window and maximizes it on a double click;
  // HTMAXBUTTON is what brings up Snap Layouts.
  const hits = await hitTest(app, [p.start, p.title, p.bar, p.menu, { x: 450, y: 300 }, p.minimize, p.maximize, p.close])
  expect(hits).toEqual([HT.CLIENT, HT.CAPTION, HT.CAPTION, HT.CLIENT, HT.CLIENT, HT.MINBUTTON, HT.MAXBUTTON, HT.CLOSE])
  // While a menu is open, React Aria's underlay covers the window, and a click on it closes the menu: the bar is the
  // page's then, not a drag.
  await named(win, 'File').click()
  await expect(win.getByRole('menu')).toBeVisible()
  await expect.poll(() => hitTest(app, [p.bar, p.title])).toEqual([HT.CLIENT, HT.CLIENT])
  await win.keyboard.press('Escape')
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect.poll(() => hitTest(app, [p.bar])).toEqual([HT.CAPTION])
  // A double click on the bar, as Windows delivers it to the frame, maximizes, and another restores. (On a control,
  // HTCLIENT, Windows sends the page's own double click instead.)
  await doubleClickMessage(app, p.bar)
  await expect.poll(() => maximized(l)).toBe(true)
  await doubleClickMessage(app, p.bar)
  await expect.poll(() => maximized(l)).toBe(false)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Windows, real input: dragging the bar moves the window, and double-clicking it maximizes', async () => {
  test.skip(process.platform !== 'win32', 'WCO is the Windows title bar (spec §9)')
  // Real input moves the real mouse, so never on a desktop someone may be using.
  test.skip(!process.env.CI && process.env.TYPOSE_REAL_INPUT !== '1', 'real input moves the real mouse: CI or TYPOSE_REAL_INPUT=1 only')
  const { l, points: p } = await placed()
  const { app } = l
  // Real input goes to whatever is under the cursor; win-input.ps1 checks again before every press.
  const reach = await reaches(app, p.bar)
  test.skip(!reach.reached, `real input can't reach the window: ${reach.under} is over its bar`)
  const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  const before = await bounds()
  await realMouse(app, 'drag', [p.bar, { x: p.bar.x + 60, y: p.bar.y + 40 }])
  const after = await bounds()
  // Within a few px: Windows' move loop can trail the cursor's last steps (57, 38 on PR CI's first run).
  expect(Math.abs(after.x - before.x - 60), `moved ${after.x - before.x}, ${after.y - before.y}`).toBeLessThanOrEqual(4)
  expect(Math.abs(after.y - before.y - 40), `moved ${after.x - before.x}, ${after.y - before.y}`).toBeLessThanOrEqual(4)
  expect(after.width).toBe(900)
  await realMouse(app, 'dblclick', [p.bar])
  await expect.poll(() => maximized(l)).toBe(true)
  await realMouse(app, 'dblclick', [p.bar])
  await expect.poll(() => maximized(l)).toBe(false)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('macOS: the traffic lights are centred in the 40 px bar, which has no menu bar, and a long title keeps clear of them', async () => {
  test.skip(!MAC, 'the traffic lights are macOS’s')
  const l = await launch({ file: fixture(`${'a-long-file-name-'.repeat(14)}.txt`, 'text\n') }) // a title wider than the bar
  const { app, win } = l
  await waitOpen(win)
  // AppKit's window buttons are 14 px tall: centred in 40 px, they start 13 px down. Spike A placed them there.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getWindowButtonPosition())).toEqual({ x: 14, y: (40 - 14) / 2 })
  expect((await win.locator('.titlebar').boundingBox())!.height).toBe(40)
  await expect(win.getByRole('menubar')).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'Start page', exact: true })).toHaveCount(0)
  // The lights take the first 68 px (x 14, three buttons); the title ellipsizes after 80.
  const title = (await win.locator('.title').boundingBox())!
  expect(title.x).toBeGreaterThanOrEqual(80)
  expect(title.x + title.width).toBeLessThanOrEqual((await win.evaluate(() => innerWidth)) - 80)
  await finish(l)
})

/** The app menu as main left it: each menu's role or label, and its items' ('|' for a separator). */
const appMenu = (l: Launched) =>
  l.app.evaluate(({ Menu }) => {
    const m = Menu.getApplicationMenu()
    return m && m.items.map((i) => ({ label: i.label, role: i.role, items: i.submenu?.items.map((s) => s.type === 'separator' ? '|' : s.role ?? s.label) }))
  })
const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`)
const lifetime = (l: Launched) => l.win.evaluate(() => (window as unknown as { pageLifetime?: string }).pageLifetime)

test('macOS: the shared command table drives the native menu, and Cmd+R reloads the document', async () => {
  test.skip(!MAC, 'the native menu bar is macOS’s (brief §3.2)')
  const l = await launch({ file: fixture('accelerators.txt', lines.join('\n')) })
  const { win } = l
  await waitOpen(win)
  // Spec §9's native menus: the menu bar's, with Settings… in the app menu, its Quit for Exit, Close Window in File,
  // and the role items every Mac app has. It has no reload, developer-tools or zoom roles. (Whether sendInputEvent's
  // keys reach a Mac menu is unverified, so the dead-key test below is Windows' and Linux's.)
  const menu = await appMenu(l)
  expect(menu?.slice(1).map((m) => m.role ?? m.label)).toEqual(['File', 'Edit', 'View', 'windowmenu', 'help'])
  expect(menu?.[0].items).toEqual(['about', '|', 'Settings…', '|', 'services', '|', 'hide', 'hideothers', 'unhide', '|', 'quit'])
  // #43: a native menu click carries no web gesture for a hand-off's token, so the two hand-offs are not in it.
  expect(menu?.[1].items).toEqual(['Open file…', 'Open folder…', 'Reload', 'Print…', '|', 'Copy path', '|', 'Close tab', 'Reopen closed tab', 'Clear recently closed tabs', '|', 'close'])
  // Edit's Copy and Select All are how Cmd+C and Cmd+A reach the page.
  expect(menu?.[2].items).toEqual(['undo', 'redo', '|', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall', '|', 'Speech', '|', ...MENU_ROWS('Exit').Edit])
  expect(menu?.[3].items).toEqual(MENU_ROWS('Exit').View)
  expect(menu?.[5].items).toEqual(MENU_ROWS('Exit').Help)
  await win.evaluate(() => Object.assign(window, { pageLifetime: 'the first page' }))
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await pressAsOS(l, 'R', ['meta'])
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '2')
  expect(await lifetime(l)).toBe('the first page')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Electron’s default menu is gone: Force Reload and its other accelerators do nothing, and Ctrl+R is Reload', async () => {
  test.skip(MAC, 'macOS has its own minimal menu (above)')
  const l = await launch({ file: fixture('accelerators.txt', lines.join('\n')) })
  const { app, win } = l
  await waitOpen(win)
  expect(await appMenu(l)).toBeNull()
  await win.evaluate(() => Object.assign(window, { pageLifetime: 'the first page' }))
  // With the OS's focus and the bar allowed to show, a live menu's accelerators answer: the control below shows it.
  await osFocus(l)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMenuBarVisibility(true))
  // Positive control: here and now, a menu's accelerator is reached. A throwaway menu counts Force Reload's key; then,
  // gone again as main leaves it, the same key and the default menu's others do nothing.
  const presses = () => app.evaluate(() => (globalThis as { controlPresses?: number }).controlPresses ?? 0)
  await app.evaluate(({ Menu }) => {
    const count = () => void ((globalThis as { controlPresses?: number }).controlPresses = ((globalThis as { controlPresses?: number }).controlPresses ?? 0) + 1)
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Control', submenu: [{ label: 'Count', accelerator: 'Shift+CmdOrCtrl+R', click: count }] }]))
  })
  await pressAsOS(l, 'R', ['control', 'shift'])
  await expect.poll(presses).toBe(1)
  await app.evaluate(({ Menu }) => Menu.setApplicationMenu(null))
  await win.locator('.vl-scroller').focus()
  await pressAsOS(l, 'R', ['control', 'shift']) // Force Reload
  await pressAsOS(l, 'I', ['control', 'shift']) // Toggle Developer Tools
  // Zoom In (Ctrl+=) and Full Screen (F11) are now Typose's own commands, shared with the palette, so they are no longer expected to be dead.
  await win.waitForTimeout(1000) // a page reload, the dev tools or a zoom would have begun by now
  expect(await presses()).toBe(1)
  expect(await lifetime(l)).toBe('the first page')
  expect(
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      return { devTools: w.webContents.isDevToolsOpened(), zoom: w.webContents.getZoomFactor(), fullScreen: w.isFullScreen() }
    })
  ).toEqual({ devTools: false, zoom: 1, fullScreen: false })
  // Select All and Copy use the document source, including text outside the mounted viewport.
  const copied = await recordClipboard(app)
  await pressAsOS(l, 'A', ['control'])
  await pressAsOS(l, 'C', ['control'])
  await expect.poll(async () => (await copied()).at(-1)).toBe(lines.join('\n'))
  // Ctrl+R is the page's own Reload (PR 4): the document's next generation, in the same page.
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '1')
  await pressAsOS(l, 'R', ['control'])
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '2')
  expect(await lifetime(l)).toBe('the first page')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

/** Waits up to 15 s for the app to exit, and checks it was a clean quit sequence, exit 0 (plan C9). */
async function quitCleanly(l: Launched): Promise<void> {
  expect(await Promise.race([l.exited, new Promise((ok) => setTimeout(() => ok('no exit within 15 s'), 15_000))])).toEqual({ code: 0, signal: null })
  const log = lifecycle(l.userData)
  const [before, will, quit] = ['before-quit', 'will-quit', 'quit'].map((e) => log.findIndex((r) => r.event === e))
  expect(0 < before && before < will && will < quit).toBe(true)
  expect(log[quit]).toMatchObject({ code: 0 })
}

test('the menu bar lists each menu’s rows in order with separators and shortcuts, and File runs Reload, Open file… and Exit; the real Open dialog never opens', async () => {
  test.skip(MAC, 'macOS has the native menus instead (brief §3.2)')
  const first = fixture('menu-first.txt', 'first file\n')
  const second = fixture('menu-second.txt', 'second file\n')
  const l = await launch({ file: first })
  const { app, win } = l
  await waitOpen(win)
  await stubOpenDialog(app, second)

  // The four names, then each menu's rows: Right goes from one open menu to the next, and from Help back to File.
  await expect(win.getByRole('menubar').getByRole('menuitem')).toHaveText(['File', 'Edit', 'View', 'Help'])
  await named(win, 'File').click()
  for (const [menu, list] of Object.entries(MENU_ROWS(EXIT))) {
    await expect(opened(win, menu)).toBeVisible()
    expect(await rows(win, menu), menu).toEqual(list)
    await win.keyboard.press('ArrowRight')
  }
  // A row's shortcut is at its right, and describes it. Read once, not polled: just after an open, a stale menu once
  // showed Reload disabled until App next rendered.
  const reload = opened(win, 'File').getByRole('menuitem', { name: 'Reload', exact: true })
  await expect(reload.locator('kbd')).toHaveText('Ctrl+R')
  await expect(reload).toHaveAccessibleDescription('Ctrl+R')
  expect(await reload.getAttribute('aria-disabled')).toBeNull()
  // Escape closes it and gives focus back to its name.
  await win.keyboard.press('Escape')
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect(named(win, 'File')).toBeFocused()

  await menuCommand(win, 'File', 'Reload')
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect(win.locator('.raw-host')).toHaveAttribute('data-gen', '2')
  // Open file… browses at once until something is recent. Wait for menu-first.txt to be one, so it offers Quick open.
  await expect.poll(() => { try { return JSON.parse(readFileSync(join(l.userData, 'session.json'), 'utf8')).recents.length } catch { return 0 } }).toBe(1)
  await menuCommand(win, 'File', 'Open file…')
  await expect(win.getByRole('dialog', { name: 'Quick open' })).toBeVisible()
  await win.getByRole('button', { name: 'Browse…', exact: true }).click()
  await expect(win.locator('.card-name')).toHaveText('menu-second.txt')
  expect(await app.evaluate(() => (globalThis as { dialogCalls?: number }).dialogCalls)).toBe(1)
  await menuCommand(win, 'File', EXIT)
  await quitCleanly(l)
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('the menu bar is a menubar: the arrows move along it, pointing opens another menu while one is open, F10 and a lone Alt reach File and go back, and a row with nothing to act on is disabled', async () => {
  test.skip(MAC, 'macOS has the native menus instead (brief §3.2)')
  const l = await launch({ file: fixture('menu-keys.txt', 'keys\n') })
  const { win } = l
  await waitOpen(win)
  const scroller = win.locator('.vl-scroller')
  // F10 goes to File and back; the bar is one tab stop, which Left and Right move.
  await scroller.focus()
  await win.keyboard.press('F10')
  await expect(named(win, 'File')).toBeFocused()
  await win.keyboard.press('ArrowLeft')
  await expect(named(win, 'Help')).toBeFocused()
  await expect(win.getByRole('menubar').locator('[tabindex="0"]')).toHaveText('Help')
  await win.keyboard.press('ArrowRight')
  await expect(named(win, 'File')).toBeFocused()
  await win.keyboard.press('F10')
  await expect(scroller).toBeFocused()
  // So does a lone Alt; Alt with another key doesn't.
  await win.keyboard.press('Alt')
  await expect(named(win, 'File')).toBeFocused()
  await win.keyboard.press('Alt')
  await expect(scroller).toBeFocused()
  await win.keyboard.press('Alt+KeyX')
  await expect(scroller).toBeFocused()
  // Down opens a menu on its first row, Right the next on its first, and Escape gives the focus to that one's name.
  await win.keyboard.press('F10')
  await win.keyboard.press('ArrowDown')
  await expect(opened(win, 'File').getByRole('menuitem', { name: 'Open file…', exact: true })).toBeFocused()
  await win.keyboard.press('ArrowRight')
  await expect(opened(win, 'Edit').getByRole('menuitem', { name: 'Copy selection', exact: true })).toBeFocused()
  await win.keyboard.press('ArrowLeft')
  await win.keyboard.press('ArrowLeft')
  await expect(opened(win, 'Help').getByRole('menuitem', { name: 'Keyboard shortcuts', exact: true })).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect(named(win, 'Help')).toBeFocused()
  // Pointing at another name opens its menu only while one is open; a click on the open one's name closes it.
  await named(win, 'Edit').hover()
  await expect(win.getByRole('menu')).toHaveCount(0)
  await named(win, 'File').click()
  await named(win, 'View').hover()
  await expect(opened(win, 'View')).toBeVisible()
  await expect(win.getByRole('menu')).toHaveCount(1)
  await named(win, 'View').click()
  await expect(win.getByRole('menu')).toHaveCount(0)
  await expect(named(win, 'View')).toBeFocused()
  // With no file open, the rows that act on one are disabled, and a click on one does nothing.
  await win.keyboard.press('ControlOrMeta+W')
  await expect(win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  await named(win, 'File').click()
  const reload = opened(win, 'File').getByRole('menuitem', { name: 'Reload', exact: true })
  await expect(reload).toHaveAttribute('aria-disabled', 'true')
  await reload.click({ force: true })
  await expect(opened(win, 'File')).toBeVisible()
  await win.keyboard.press('Escape')
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('in the smallest window the menu names neither wrap nor shrink, and the title gives way', async () => {
  test.skip(MAC, 'macOS has the native menus instead (brief §3.2)')
  const l = await launch({ file: fixture(`${'a-long-file-name-'.repeat(8)}.txt`, 'text\n') })
  const { app, win } = l
  await waitOpen(win)
  const sizes = () => win.getByRole('menubar').getByRole('menuitem').evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]))
  const wide = await sizes()
  // Brief §9's minimum window.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 480)) // Linux's frame is outside it
  await expect.poll(() => win.evaluate(() => innerWidth)).toBe(720)
  expect(await sizes()).toEqual(wide)
  const title = win.locator('.titlebar .title')
  expect(await title.evaluate((el) => getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth)).toBe(true)
  const [toggle, box] = [(await win.locator('.sidebar-toggle').boundingBox())!, (await title.boundingBox())!]
  expect(box.x).toBeGreaterThanOrEqual(toggle.x + toggle.width)
  if (process.platform === 'win32') {
    const area = await win.evaluate(() => (navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay.getTitlebarAreaRect().toJSON() as DOMRect)
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width)
  }
  expect(l.pageErrors).toEqual([])
  await finish(l)
})

test('Ctrl+Q quits on Linux (brief §7.2), as File’s Quit does; on Windows it does nothing', async () => {
  test.skip(MAC, 'Cmd+Q is the native app menu’s Quit')
  const l = await launch()
  await expect(l.win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  // On Linux the page closes on the keydown, before Playwright sends the keyup (PR CI run 40098228365).
  await l.win.keyboard.press('Control+Q').catch(() => {})
  if (process.platform === 'linux') await quitCleanly(l)
  else {
    await l.win.waitForTimeout(1000)
    expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  }
  expect(l.pageErrors).toEqual([])
  await finish(l)
})
