import { BrowserWindow, Menu, MessageChannelMain, app, clipboard, crashReporter, dialog, ipcMain, protocol, screen, session, shell, systemPreferences, utilityProcess } from 'electron'
import type { IpcMainInvokeEvent, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import coreHostPath from '../core-host/index?modulePath'
import { MAX_PRINT_PAGES, type Command, type PrintDocumentResult } from '../shared/protocol'
import { fromMainApp, openExternal } from './external'
import { writeClipboardText } from './clipboard'
import { saveImage, saveSlots } from './save-image'
import { dropPaths, handoff, launchPaths } from './launch'
import { gestures, handOff, type HandoffAction } from './handoff'
import { startLifecycle } from './lifecycle'
import { envWhole, isMark, marksHook } from './marks'
import { SessionStore } from './session-store'
import { ConfigStore, type TomlCodec } from './config-store'
import { COMMANDS, MENUS } from '../shared/commands'
import { addonTarget } from '../shared/addon-target'
import { MAX_PRINT_PDF_BYTES, physicalPageCount, validatePrintDocument } from './print-validation'
import { printWithDialog, spoolKeeper } from './print-dialog'
import { DRAW_PARTITION, drawJobs } from './draw'

const mainStart = Date.now() // plan C8's first startup mark: read now, written once the hook is set up below

// Plan C9: armed before anything else. Minidumps stay on this machine (spec §7.3).
crashReporter.start({ uploadToServer: false })
// Spec §8.1: one instance per profile. A second launch hands the first its own argv and cwd (the event's `argv` is
// Chromium's re-parse: switches moved first, whitespace trimmed) and exits 0 here, before it logs or writes a
// `running` marker (C9). Before the message loop, app.exit ends the process at once; app.quit would still emit ready.
if (!app.requestSingleInstanceLock({ argv: process.argv, cwd: process.cwd() })) app.exit(0)
const log = startLifecycle()
const sessionStore = new SessionStore(join(app.getPath('userData'), 'session.json'))
app.on('before-quit', () => { sessionStore.flush() })
// Plan C8's startup controls, compiled only into the test-hooks build: show() a set delay after both
// ready-to-show and the title bar's paint, or delay React's mount.
const showDelay = __TEST_HOOKS__ ? envWhole('TYPOSE_TEST_DELAY_SHOW', process.env.TYPOSE_TEST_DELAY_SHOW, 'ms') : 0
const mountDelay = __TEST_HOOKS__ ? envWhole('TYPOSE_TEST_DELAY_MOUNT', process.env.TYPOSE_TEST_DELAY_MOUNT, 'ms') : 0
const fontDelay = __TEST_HOOKS__ ? envWhole('TYPOSE_TEST_DELAY_FONTS', process.env.TYPOSE_TEST_DELAY_FONTS, 'ms') : 0
// Plan C5's per-read delay, for the test-hooks addon: every chunk the core reads from disk waits this long first.
const readDelay = __TEST_HOOKS__ ? envWhole('TYPOSE_TEST_READ_DELAY', process.env.TYPOSE_TEST_READ_DELAY, 'ms') : 0
// Plan C1's budget override, for the test-hooks addon: the ledger's limit in bytes, in place of a quarter of RAM.
const budget = __TEST_HOOKS__ ? envWhole('TYPOSE_TEST_BUDGET', process.env.TYPOSE_TEST_BUDGET, 'bytes') : 0
// The test-hooks build records each stop of a draw (draw.ts) for e2e: `globalThis.typoseDrawStops`.
const drawStops: { reason: 'time' | 'memory'; pid: number }[] = []
if (__TEST_HOOKS__) (globalThis as { typoseDrawStops?: typeof drawStops }).typoseDrawStops = drawStops
let titlebarPainted: () => void = () => {}

// No proxy resolution at all: with Windows' "Automatically detect settings" on, Chromium otherwise runs WPAD
// (a DNS lookup for "wpad") at startup in every network context, though Typose requests nothing (spec §7.3).
app.commandLine.appendSwitch('no-proxy-server')
// A renderer's `<link rel=dns-prefetch>` bypasses webRequest and CSP (spec §7.3). Blink's setting suppresses that
// speculative DNS before any window exists. Electron 45.3.2's Preconnect path emits a session event without opening
// a socket; Typose installs no handler. The test-hooks build can withhold the DNS setting to prove the NetLog gate.
const speculative = __TEST_HOOKS__ && process.env.TYPOSE_TEST_ALLOW_SPECULATIVE === '1'
if (!speculative) app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false')

// macOS: no window restoration. Typose restores no window through AppKit, yet after a crash AppKit asks at the next
// launch whether to reopen its windows, in a modal that holds the launch short of ready until someone answers it: on
// CI, for good (main-macos runs 40067408502 and 40072658390, after lifecycle.e2e.ts's deliberate crash). It's set
// before the run loop starts: AppKit restores windows, and asks, from inside it.
if (process.platform === 'darwin') systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true })

// Plan §5's read-only measurement hook. A refused path, or a write that fails, is logged and never stops startup.
const mark = marksHook(process.env.TYPOSE_MARKS, log)
mark?.('mainStart', { t: mainStart })

protocol.registerSchemesAsPrivileged([
  { scheme: 'typose', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } }
])

const ORIGIN = 'typose://app'
const ALLOWED = app.isPackaged ? /^(typose|data|blob):/ : /^(typose|data|blob|devtools):/
const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css'
}
// Spec §7.1, sent as a header on every app response rather than a meta tag. No inline script; inline style stays
// allowed, as in the spike, because React Aria injects a style element.
const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** Files queued before the page asks for them; subsequent opens are delivered individually. */
let pendingPaths = launchPaths(process.argv, process.cwd(), !!process.defaultApp)
/** Z79: the newest 1,024 paths main handed the page, which a hand-off may name as they are. */
const granted = new Set<string>()
const grant = (path: string) => {
  granted.delete(path) // re-granting makes it the newest
  granted.add(path)
  if (granted.size > 1024) granted.delete(granted.values().next().value!)
}
pendingPaths.forEach(grant)
let deliver = (path: string) => { grant(path); pendingPaths.push(path) }
// macOS names files through open-file, not argv: before ready for the file a launch opens, and after.
app.on('open-file', (event, path) => {
  event.preventDefault()
  deliver(path)
})

/**
 * Every session a page loads in, the app page's and the drawing page's (draw.ts), gets the same: the spellchecker off,
 * the app's scheme with its CSP header, the network guard and the permission handlers.
 */
function harden(ses: Session, appWindow: () => BrowserWindow): void {
  // Chromium's hunspell (Linux, and Windows for languages it lacks) loads its dictionaries even with spellcheck off,
  // and downloads a missing one through a loader the network guard never sees. Point those downloads at our own
  // scheme, where nothing serves them, before any window exists (spec §7.3).
  ses.setSpellCheckerDictionaryDownloadURL(`${ORIGIN}/no-dictionaries/`)
  ses.setSpellCheckerEnabled(false)
  const rendererDir = join(__dirname, '../renderer')
  // Read with fs, not net.fetch: net.fetch(file:) would itself be cancelled by the network guard below.
  ses.protocol.handle('typose', async (req) => {
    const file = join(rendererDir, decodeURIComponent(new URL(req.url).pathname))
    if (!file.startsWith(rendererDir + sep)) return new Response('bad path', { status: 400 })
    try {
      const body = await readFile(file)
      const type = MIME[extname(file)] ?? 'application/octet-stream'
      return new Response(body, { headers: { 'content-type': type, 'content-security-policy': CSP } })
    } catch {
      return new Response('not found', { status: 404 })
    }
  })
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !ALLOWED.test(details.url) })
  })
  // Electron grants every permission unless a handler says otherwise. Typose refuses them all, in every window and
  // frame, but the one its page uses: Copy path's navigator.clipboard.writeText and Rendered's Copy image's
  // navigator.clipboard.write, from the app page (C4's check). Main's own clipboard, dialogs, shell and full screen take no
  // permission.
  const allowed = (contents: WebContents | null, permission: string, mainFrame: boolean) => permission === 'clipboard-sanitized-write' &&
    mainFrame && !!contents && !contents.isDestroyed() && fromMainApp(appWindow(), { sender: contents, senderFrame: contents.mainFrame })
  ses.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed(contents, permission, details.isMainFrame)))
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => allowed(contents, permission, details.isMainFrame))
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_request, callback) => callback(null))
}

/** Plan C7: the core host is respawned at most once in this long. */
const RESPAWN_EVERY = 60_000
let sessions = 0
let respawned = -Infinity
let quitting = false
app.on('before-quit', () => (quitting = true))
const coreStopped = () => Promise.reject(new Error("Typose's core isn't running"))
/** Z79: asks the live core host for the path of something it holds (dispatch.ts's `handoffPath`). */
let askCore: (subject: unknown) => Promise<string> = coreStopped

/**
 * Spawns the core host as a new session (plan C7) and hands one end of a fresh channel to each side. When it dies,
 * the renderer is told (it fails every pending call with CoreGone), the session's port and listeners are torn
 * down, and a new session is spawned: at once, or, after a second death within 60 s, once 60 s have passed since
 * the last respawn. Until then the app shows the stopped state.
 */
function spawnCore(win: BrowserWindow, loaded: Promise<void>): void {
  const id = ++sessions
  const core = utilityProcess.fork(coreHostPath, [], { serviceName: 'typose-core' })
  const { port1, port2 } = new MessageChannelMain()
  core.postMessage(__TEST_HOOKS__ ? { session: id, readDelay, budget } : { session: id }, [port1])
  let exited = false
  void loaded.then(() => {
    // Only to the app page (C4's check): Chromium's error page can stand in its place in the main frame.
    const frame = win.isDestroyed() ? null : win.webContents.mainFrame
    if (!exited && frame && fromMainApp(win, { sender: win.webContents, senderFrame: frame })) frame.postMessage('core-port', { session: id }, [port2])
  })
  const asks = new Map<number, { ok(path: string): void; fail(e: Error): void }>()
  let nextAsk = 0
  core.on('message', (reply: { handoff?: unknown; path?: unknown; error?: unknown } | null) => {
    const ask = typeof reply?.handoff === 'number' ? asks.get(reply.handoff) : undefined
    if (!ask) return
    asks.delete(reply!.handoff as number)
    if (typeof reply!.path === 'string') ask.ok(reply!.path)
    else ask.fail(new Error(typeof reply!.error === 'string' ? reply!.error : 'refused'))
  })
  const ask = (subject: unknown) => new Promise<string>((ok, fail) => {
    const n = ++nextAsk
    asks.set(n, { ok, fail })
    core.postMessage({ handoff: n, subject })
  })
  askCore = ask
  core.once('spawn', () => log('utility-spawn', { session: id, utilityPid: core.pid }))
  core.once('exit', (code) => {
    exited = true
    if (askCore === ask) askCore = coreStopped
    for (const pending of asks.values()) pending.fail(new Error("Typose's core stopped"))
    asks.clear()
    log('utility-exit', { session: id, code })
    port1.close()
    port2.close()
    core.removeAllListeners()
    if (quitting || win.isDestroyed()) return
    void loaded.then(() => {
      if (!win.isDestroyed()) win.webContents.send('core-gone', { session: id })
    })
    const wait = Math.max(0, respawned + RESPAWN_EVERY - performance.now()) // monotonic: a clock change can't shorten it
    if (wait > 0) log('core-stopped', { session: id, respawnInMs: wait })
    setTimeout(() => {
      if (quitting || win.isDestroyed()) return
      respawned = performance.now()
      spawnCore(win, loaded)
    }, wait)
  })
}

/** Brief §3.1's bar, in logical px. macOS centres its traffic lights in it: AppKit's are 14 px tall (spike A's 13). */
const TITLE_BAR = 40
const TRAFFIC_LIGHTS = { x: 14, y: (TITLE_BAR - 14) / 2 }

function createWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const isLinux = process.platform === 'linux'
  const saved = sessionStore.snapshot().window
  const reachable = saved?.x !== undefined && saved.y !== undefined && screen.getAllDisplays().some(display =>
    saved.x! + saved.width > display.workArea.x && saved.x! < display.workArea.x + display.workArea.width &&
    saved.y! + saved.height > display.workArea.y && saved.y! < display.workArea.y + display.workArea.height)
  const win = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 800,
    ...(reachable ? { x: saved!.x, y: saved!.y } : {}),
    minWidth: 720, // brief §9's minimum window
    minHeight: 480,
    show: false,
    backgroundColor: '#111113',
    // Spec §9: on Windows the native caption buttons overlay the bar (WCO, whose maximize button gives Snap Layouts);
    // macOS insets its traffic lights; Linux keeps the native frame, best effort (Z28).
    titleBarStyle: isLinux ? 'default' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: TRAFFIC_LIGHTS }
      : isLinux
        ? {}
        : { titleBarOverlay: { color: '#111113', symbolColor: '#EDEDED', height: TITLE_BAR } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // View zoom belongs to this window rather than every page with the app's origin.
  win.webContents.setZoomMode('isolated')
  // Not once a quit has begun: the window would only flash up as it closes.
  win.once('ready-to-show', () => {
    mark?.('readyToShow')
    if (!showDelay && !quitting) win.show()
  })
  win.on('show', () => {
    log('window-shown')
    // Plan C8: shellVisible is the title bar's first presentation after this; runs record the refresh rate. Under the
    // hook, the page is told, so it can find that presentation if the title bar was presented while hidden.
    if (!mark) return
    mark('show', { hz: screen.getDisplayMatching(win.getBounds()).displayFrequency })
    win.webContents.send('shown')
  })
  win.on('unresponsive', () => log('unresponsive'))
  win.on('responsive', () => log('responsive'))
  // A closed window keeps no listeners. On macOS, one shown just before its quit can get its visibility event after
  // it's destroyed, and Electron's own visibility listener then throws on it, so the app never exits (main-macos runs
  // 40070774628 and 40072219356).
  win.once('closed', () => win.removeAllListeners())
  return win
}

/**
 * macOS's native menus (spec §9), from the menu bar's grouping: the app menu with Settings…, File, Edit, View, Window
 * and Help, with Cmd+W closing a tab (or the empty window, brief §7.2). Edit keeps every Mac app's role items (its Copy
 * and Select All are how Cmd+C and Cmd+A reach the page), so Copy selection has no accelerator of its own. Exit is the
 * app menu's Quit, and the two hand-offs stay out: a native click carries no web gesture for their token (#43). Labels
 * and accelerators come from the same table as the palette and shortcut reference.
 */
function macMenu(win: BrowserWindow): Menu {
  const run = (command: Command) => () => win.isDestroyed() || win.webContents.send('command', command)
  const item = (id: Command): MenuItemConstructorOptions => {
    const command = COMMANDS.find(command => command.id === id)!
    return { label: command.label, ...(command.shortcut && id !== 'copy' ? { accelerator: command.shortcut.replace('Ctrl+', 'Cmd+') } : {}), click: run(id) }
  }
  const items = (title: string, leave: readonly Command[] = []): MenuItemConstructorOptions[] => MENUS.find(menu => menu.title === title)!.sections
    .map(section => section.filter(id => !leave.includes(id))).filter(section => section.length)
    .flatMap((section, index) => [...(index ? [{ type: 'separator' as const }] : []), ...section.map(item)])
  return Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { ...item('settings'), label: 'Settings…' }, { type: 'separator' }, { role: 'services' },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [...items('File', ['settings', 'exit', 'show-in-folder', 'open-default']), { type: 'separator' }, { role: 'close', accelerator: 'Shift+Cmd+W' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' },
      { role: 'delete' }, { role: 'selectAll' }, { type: 'separator' }, { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
      { type: 'separator' }, ...items('Edit')] },
    { label: 'View', submenu: items('View') },
    { role: 'windowMenu' },
    { role: 'help', submenu: items('Help') }
  ])
}

/** Calls from the preload: only from this window's app page, and with exactly `arity` arguments (plan C4). */
function handle(win: BrowserWindow, channel: string, fn: (...args: unknown[]) => unknown, arity = 0): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!fromMainApp(win, event) || args.length !== arity) throw new Error(`refused ${channel}`)
    return fn(...args)
  })
}

void app.whenReady().then(() => {
  log('ready') // with did-finish-load below, how far a launch whose window never came got (plan C9)
  mark?.('ready')
  for (const ses of [session.defaultSession, session.fromPartition(DRAW_PARTITION)]) harden(ses, () => win)
  const win = createWindow()
  // Diagrams draw in a hidden window of their own (draw.ts), made on the first diagram and closed with this window: a
  // live one would keep window-all-closed from firing.
  // A renderer's pid reads 0 before its process has launched and after it has exited: that is no process.
  const osPid = (contents: WebContents) => { const pid = contents.getOSProcessId(); return Number.isInteger(pid) && pid > 0 ? pid : undefined }
  const drawing = drawJobs({
    spawn: () => {
      // On this window's display, whose width C4 lays out to; the job gives Gantt its container's width.
      const { x, y } = screen.getDisplayMatching(win.getBounds()).workArea
      const w = new BrowserWindow({ show: false, x, y, webPreferences: { partition: DRAW_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false } })
      w.webContents.on('will-navigate', e => e.preventDefault())
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      let ended = false
      const gone = new Promise<void>(ok => w.webContents.once('render-process-gone', () => { ended = true; ok() }))
      return {
        loaded: w.loadURL(`${ORIGIN}/draw.html`),
        gone,
        pid: () => ended || w.isDestroyed() ? undefined : osPid(w.webContents),
        draw: (source64, width) => w.webContents.executeJavaScript(`typoseDraw(${JSON.stringify(source64)}, ${width})`),
        close: () => { if (!w.isDestroyed()) w.destroy() }
      }
    },
    appPid: () => win.isDestroyed() ? undefined : osPid(win.webContents),
    memory: pid => {
      const memory = app.getAppMetrics().find(metric => metric.pid === pid)?.memory
      return memory && 1024 * (process.platform === 'win32' ? memory.privateBytes ?? memory.workingSetSize : memory.workingSetSize)
    },
    // SIGKILL, which a POSIX renderer can't catch; on Windows every signal terminates.
    kill: pid => process.kill(pid, 'SIGKILL'),
    stopped: __TEST_HOOKS__ ? stop => { drawStops.push(stop) } : undefined
  })
  win.on('closed', () => drawing.close())
  handle(win, 'draw-diagram', (source, width) => drawing.draw(source, width), 2)
  const codec = require(`typose-node/${__TEST_HOOKS__ ? 'hooks/' : ''}typose-node.${addonTarget(process.platform, process.arch)}.node`) as TomlCodec
  const configStore = new ConfigStore(app.getPath('userData'), codec)
  if (sessionStore.snapshot().window?.maximized) win.maximize()
  const rememberBounds = () => { if (!win.isDestroyed()) sessionStore.bounds({ ...win.getNormalBounds(), maximized: win.isMaximized() }) }
  win.on('resize', rememberBounds)
  win.on('move', rememberBounds)
  handle(win, 'load-session', () => {
    const workspace = sessionStore.snapshot()
    delete workspace.window
    return workspace
  })
  handle(win, 'load-settings', () => configStore.snapshot())
  handle(win, 'change-setting', (key, value, revision) => configStore.update(key, value, revision), 3)
  handle(win, 'export-theme', (name, tokens) => configStore.exportTheme(name, tokens), 2)
  ipcMain.handle('chrome-theme', (event, ...args: unknown[]) => {
    if (!fromMainApp(win, event) || args.length !== 3 || typeof args[0] !== 'boolean' || typeof args[1] !== 'string' || typeof args[2] !== 'string' || !/^#[0-9a-f]{6}$/i.test(args[1]) || !/^#[0-9a-f]{6}$/i.test(args[2])) return false
    if (process.platform === 'win32') win.setTitleBarOverlay({ color: args[1], symbolColor: args[2] })
    win.setBackgroundColor(args[1])
    return true
  })
  ipcMain.handle('full-screen', (event, ...args: unknown[]) => {
    if (!fromMainApp(win, event) || args.length) return false
    win.setFullScreen(!win.isFullScreen()); return true
  })
  // View zoom has this one writer, which steps the browser's factor in the order the steps arrive (brief §6.5).
  ipcMain.on('zoom', (event, ...args: unknown[]) => {
    const [action] = args
    if (!fromMainApp(win, event) || args.length !== 1 || action !== 'in' && action !== 'out' && action !== 'reset') return
    const factor = action === 'reset' ? 1 : win.webContents.getZoomFactor() * (action === 'in' ? 1.1 : 1 / 1.1)
    win.webContents.setZoomFactor(Math.max(0.5, Math.min(2, factor)))
  })
  ipcMain.handle('save-session', (event, ...args: unknown[]) => {
    if (!fromMainApp(win, event) || args.length !== 1) return false
    return sessionStore.update(args[0])
  })
  let closeRequest = 0, allowClose = false, finishClose: (() => void) | undefined
  ipcMain.on('session-captured', (event, request: unknown) => {
    if (fromMainApp(win, event) && request === closeRequest) finishClose?.()
  })
  win.on('close', event => {
    rememberBounds()
    if (allowClose || win.webContents.isDestroyed() || win.webContents.isLoadingMainFrame()) { sessionStore.flush(); return }
    event.preventDefault()
    if (finishClose) return
    const request = ++closeRequest
    const timeout = setTimeout(() => finishClose?.(), 1000)
    finishClose = () => {
      clearTimeout(timeout)
      finishClose = undefined
      sessionStore.flush()
      allowClose = true
      win.close()
    }
    win.webContents.send('capture-session', request)
  })
  // Electron's default menu goes (PR 4's residual): its accelerators, Force Reload's Ctrl+Shift+R among them, were live
  // even with its bar hidden. The page's menu bar is the menu on Windows and Linux; macOS gets native ones (spec §9).
  Menu.setApplicationMenu(process.platform === 'darwin' ? macMenu(win) : null)
  // Spec §6.2's accessibility mode: Electron's accessibility support, at each load and on every change. Electron has it
  // on macOS and Windows only, where Z28 gates accessibility. Linux can't tell whether a screen reader is on, so its
  // mode is always on and every Markdown block stays in the accessibility tree (Z92).
  if (process.platform !== 'linux') {
    const sendA11y = () => win.isDestroyed() || win.webContents.send('a11y', app.isAccessibilitySupportEnabled())
    win.webContents.on('did-finish-load', sendA11y)
    app.on('accessibility-support-changed', sendA11y)
  } else win.webContents.on('did-finish-load', () => win.isDestroyed() || win.webContents.send('a11y', true))
  // The renderer's startup marks (plan C8): a known name and a whole-ms time, from this window's app page (C4).
  ipcMain.on('mark', (event, name: unknown, t: unknown) => {
    if (!fromMainApp(win, event) || !isMark(name, t)) return
    mark?.(name, { t })
    if (__TEST_HOOKS__ && name === 'titlebarPainted') titlebarPainted()
  })
  if (showDelay) {
    const painted = new Promise<void>((ok) => (titlebarPainted = ok))
    void Promise.all([once(win, 'ready-to-show'), painted]).then(() => setTimeout(() => quitting || win.show(), showDelay))
  }
  const loaded = new Promise<void>((ok) =>
    win.webContents.once('did-finish-load', () => {
      log('did-finish-load')
      ok()
    })
  )
  spawnCore(win, loaded) // in parallel with the page load (spec §2.1)
  // Emitted only after ready. What a second instance sends is untrusted: anything of another shape or size names nothing.
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (quitting || win.isDestroyed()) return // a hand-off during a quit opens nothing and shows no window
    const sent = handoff(data)
    if (sent) for (const path of launchPaths(sent.argv, sent.cwd, !!process.defaultApp)) deliver(path)
    if (win.isMinimized()) win.restore()
    if (win.isVisible()) win.focus() // focus() would show a window that isn't shown yet, ahead of plan C8's show
  })
  const liveDelivery = () => {
    deliver = (path) => {
      grant(path)
      if (!win.isDestroyed()) win.webContents.send('open-path', path)
    }
  }
  handle(win, 'launch-paths', () => {
    liveDelivery()
    const paths = pendingPaths
    pendingPaths = []
    return paths
  })
  handle(win, 'open-dialog', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] })
    const chosen = r.canceled ? null : (r.filePaths[0] ?? null)
    if (chosen) grant(chosen)
    return chosen
  })
  handle(win, 'folder-dialog', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  // A drop names files and folders as the dialogs above do; the preload sends only a trusted drop's items. Its files are
  // granted as Open file…'s choice is, so a hand-off may name them.
  ipcMain.handle('drop-paths', (event, ...args: unknown[]) => {
    const drop = fromMainApp(win, event) && args.length === 1 ? dropPaths(args[0]) : null
    drop?.files.forEach(grant)
    return drop
  })
  ipcMain.handle('open-external', (event: IpcMainInvokeEvent, ...args: unknown[]) => openExternal(win, event, args, (url) => shell.openExternal(url)))
  // Z79. The test-hooks build never reaches the real shell: under TYPOSE_TEST_SHELL=record it records the call for e2e
  // (`globalThis.typoseShellCalls`), and otherwise refuses. A recorded program answers as macOS's chooser would, with
  // Preview chosen; Windows' Open with… ignores the answer.
  const shellCalls: ({ action: HandoffAction; path: string } | { action: 'open'; program: string; args: readonly string[] })[] = []
  const recordShell = __TEST_HOOKS__ && process.env.TYPOSE_TEST_SHELL === 'record'
  if (recordShell) (globalThis as { typoseShellCalls?: typeof shellCalls }).typoseShellCalls = shellCalls
  const viaShell = <T>(call: (typeof shellCalls)[number], real: () => T, recorded: T): T => {
    if (!__TEST_HOOKS__) return real()
    if (!recordShell) throw new Error('Hand-offs are off in the test-hooks build unless TYPOSE_TEST_SHELL=record')
    shellCalls.push(call)
    return recorded
  }
  const gesture = gestures()
  ipcMain.on('handoff-gesture', (event, token: unknown) => { if (fromMainApp(win, event)) gesture.arm(token) })
  for (const [channel, action] of [['show-in-folder', 'show'], ['open-with-default', 'open'], ['copy-image-path', 'copy'], ['open-warned', 'warned']] as const)
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => fromMainApp(win, event)
      ? handOff(action, args, {
        takeGesture: token => gesture.take(token),
        granted, resolve: subject => askCore(subject), platform: process.platform, pathext: process.env.PATHEXT ?? '',
        isDirectory: async path => (await stat(path)).isDirectory(),
        isLink: async path => (await lstat(path)).isSymbolicLink(),
        longName: path => realpath(path),
        show: path => viaShell({ action: 'show', path }, () => shell.showItemInFolder(path), undefined),
        open: path => viaShell({ action: 'open', path }, () => shell.openPath(path), Promise.resolve('')),
        copy: path => clipboard.writeText(path),
        // A program that can't start rejects (its error's code is a string); one that ran settles with its exit code.
        run: (program, args, options) => viaShell({ action: 'open', program, args }, () => new Promise((ok, fail) => execFile(program, args, options,
          (e, stdout, stderr) => typeof e?.code === 'string' ? fail(e) : ok({ code: e ? e.code ?? 1 : 0, stdout, stderr }))),
          Promise.resolve({ code: 0, stdout: '/Applications/Preview.app/\n', stderr: '' })),
        systemRoot: process.env.SystemRoot
      })
      : { ok: false, reason: 'refused' })
  ipcMain.handle('write-clipboard', (event: IpcMainInvokeEvent, ...args: unknown[]) =>
    writeClipboardText(win, event, args, (text) => clipboard.writeText(text)))
  // Save image as… (brief §5.2): the press opens one save at once (`save-begin`, spending the hand-off token), and the
  // bytes follow when drawn (`save-image`, checked in save-image.ts, the frame and arity first, as `handle` would). The
  // test-hooks build never shows the real dialog: under TYPOSE_TEST_SAVE=record it records each suggested name
  // (`globalThis.typoseSaveNames`) and answers with `globalThis.typoseSavePath`, cancelled unless that's a string;
  // otherwise it refuses.
  const saves = saveSlots(token => gesture.take(token))
  ipcMain.on('save-begin', (event, ...args: unknown[]) => { if (fromMainApp(win, event) && args.length === 2) saves.open(event.senderFrame, args[0], args[1]) })
  const recordSave = __TEST_HOOKS__ && process.env.TYPOSE_TEST_SAVE === 'record'
  const saveNames: string[] = []
  if (recordSave) (globalThis as { typoseSaveNames?: string[] }).typoseSaveNames = saveNames
  ipcMain.handle('save-image', (event: IpcMainInvokeEvent, ...args: unknown[]) => saveImage(win, event, args, {
    takeSlot: (frame, slot) => saves.take(frame, slot),
    choose: async name => {
      if (__TEST_HOOKS__) {
        if (!recordSave) throw new Error('Saving is off in the test-hooks build unless TYPOSE_TEST_SAVE=record')
        saveNames.push(name)
        const path = (globalThis as { typoseSavePath?: unknown }).typoseSavePath
        return typeof path === 'string' ? path : undefined
      }
      const chosen = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: 'PNG image', extensions: ['png'] }], properties: ['showOverwriteConfirmation'] })
      return chosen.canceled ? undefined : chosen.filePath || undefined
    },
    write: (path, bytes) => writeFile(path, bytes)
  }))
  const keepSpooling = spoolKeeper()
  ipcMain.handle('print-document', async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!fromMainApp(win, event) || args.length !== 4) return { kind: 'refused', reason: 'Invalid print request' } satisfies PrintDocumentResult
    const [title, blocks, pages, confirmed] = args
    const checked = validatePrintDocument(title, blocks, pages)
    if (!checked.ok) return { kind: 'refused', reason: checked.reason } satisfies PrintDocumentResult
    if (typeof confirmed !== 'boolean') return { kind: 'refused', reason: 'Invalid print confirmation' } satisfies PrintDocumentResult
    const target = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      parent: win,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    })
    let spooled: Promise<unknown> = Promise.resolve()
    try {
      target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      target.webContents.on('will-navigate', e => e.preventDefault())
      await target.loadURL('about:blank')
      const title64 = Buffer.from(checked.title, 'utf8').toString('base64')
      const blocks64 = Buffer.from(checked.json, 'utf8').toString('base64')
      const install = `(() => {
        const decode = value => new TextDecoder().decode(Uint8Array.from(atob(value), c => c.charCodeAt(0)));
        const blocks = JSON.parse(decode('${blocks64}'));
        document.title = decode('${title64}');
        const policy = document.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy'; policy.content = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; object-src 'none'; base-uri 'none'"; document.head.append(policy);
        const style = document.createElement('style');
        style.textContent = '@page { size: Letter; margin: 16mm } body { box-sizing: border-box; width: 7.2in; margin: 0; color: #111; background: #fff; font: 10pt Arial, sans-serif } h1 { font: 600 15pt Arial, sans-serif; margin: 0 0 12pt } pre, code { font-family: Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere } pre { margin: 0 } table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #888; padding: 3pt 5pt; text-align: left; vertical-align: top } thead { display: table-header-group } tr, pre, blockquote { break-inside: avoid } img { max-width: 100%; max-height: 8in; object-fit: contain }';
        document.head.append(style);
        const heading = document.createElement('h1'); heading.textContent = decode('${title64}'); document.body.append(heading);
        const make = node => {
          if (Object.hasOwn(node, 'text')) return document.createTextNode(node.text);
          if (node.tag === 'math') {
            const math = value => {
              if (Object.hasOwn(value, 'text')) return document.createTextNode(value.text);
              const element = document.createElementNS('http://www.w3.org/1998/Math/MathML', value.tag);
              for (const [key, text] of Object.entries(value.attrs || {})) element.setAttribute(key, text);
              for (const child of value.children || []) element.append(math(child)); return element;
            };
            return math(node.math);
          }
          if (node.tag === 'img') { const image = document.createElement('img'); image.src = node.src; image.alt = node.alt || ''; return image; }
          const tag = node.tag === 'a' ? 'span' : node.tag; const element = document.createElement(tag);
          for (const child of node.children || []) element.append(make(child)); return element;
        };
        for (const block of blocks) document.body.append(make(block));
      })()`
      await target.webContents.executeJavaScript(install, true)
      const layoutPages = await target.webContents.executeJavaScript(`(() => {
        const pageHeight = 9.74 * 96;
        const imageAllowance = document.images.length * 8 * 96;
        return Math.ceil((document.body.scrollHeight + imageAllowance) / pageHeight * 1.25);
      })()`)
      if (!Number.isSafeInteger(layoutPages) || layoutPages < 1 || layoutPages > MAX_PRINT_PAGES)
        return { kind: 'refused', reason: `Print layout exceeds the ${MAX_PRINT_PAGES.toLocaleString()}-page physical layout bound` } satisfies PrintDocumentResult
      const pdf = await target.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize: 'Letter' })
      if (pdf.byteLength > MAX_PRINT_PDF_BYTES) return { kind: 'refused', reason: 'Print preflight exceeded its 128 MiB memory bound' } satisfies PrintDocumentResult
      const physicalPages = physicalPageCount(pdf)
      if (physicalPages === null) return { kind: 'refused', reason: 'Could not verify the physical page count; nothing was sent to the printer' } satisfies PrintDocumentResult
      if (physicalPages > MAX_PRINT_PAGES) return { kind: 'refused', reason: `Print job has ${physicalPages.toLocaleString()} physical pages; the limit is ${MAX_PRINT_PAGES.toLocaleString()}` } satisfies PrintDocumentResult
      if (__TEST_HOOKS__ && process.env.TYPOSE_TEST_PRINT === '1') return { kind: 'printed', pages: physicalPages } satisfies PrintDocumentResult
      if (physicalPages > 50 && !confirmed) {
        const answer = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Print', 'Cancel'], defaultId: 0, cancelId: 1,
          message: `Print ${physicalPages.toLocaleString()} pages?`, detail: 'Large print jobs can take a long time.' })
        if (answer.response !== 0) return { kind: 'cancelled' } satisfies PrintDocumentResult
      }
      const job = await printWithDialog(target.webContents, physicalPages, process.platform === 'win32')
      spooled = job.spooled
      const result = await job.result
      if (result.kind === 'dialog-closed') keepSpooling(() => { if (!target.isDestroyed()) target.close() }, spooled)
      return result
    } catch {
      return { kind: 'refused', reason: 'The print document could not be prepared' } satisfies PrintDocumentResult
    } finally {
      // A dialog-closed result can come while the job still spools, and closing the window then would cancel it.
      void spooled.then(() => { if (!target.isDestroyed()) target.close() })
    }
  })
  const startupQuery = new URLSearchParams()
  if (mountDelay) startupQuery.set('delayMount', String(mountDelay))
  if (fontDelay) startupQuery.set('delayFonts', String(fontDelay))
  void win.loadURL(`${ORIGIN}/index.html${startupQuery.size ? `?${startupQuery}` : ''}`)
})

app.on('window-all-closed', () => app.quit())
