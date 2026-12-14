// Launching the dev-layout app for e2e (plan §5: `_electron.launch` is for the dev layout only). Every launch gets
// a private --user-data-dir, so runs never share the app profile, and records the main process's externally
// observed exit status. `finish` keeps each run's lifecycle log, exit status and any new dumps (plan C9); a test
// that fails before calling it gets the same from the `test` exported here.
import AxeBuilder from '@axe-core/playwright'
import { type ElectronApplication, type Locator, type Page, test as base, _electron as electron, expect } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { DebugStats } from '../app/shared/protocol'
import { diagnoseLinger, exitedMeanwhile, settleLinger } from './linger'

export const APP_DIR = resolve(__dirname, '../app')
/** Generated fixtures; gitignored, and the big ones are deleted after their tests. */
export const FIXTURES = resolve(__dirname, '../.fixtures')

/**
 * Whether a wall-clock bound set on a quiet machine is judged here: always, except under CI on `noisy` systems, whose
 * hosted runners miss it. The test's other checks still run there (CONTRIBUTING.md, "Tests that need a quiet machine").
 */
export const quiet = (...noisy: NodeJS.Platform[]): boolean => !process.env.CI || !noisy.includes(process.platform)

export interface Exit {
  code: number | null
  signal: NodeJS.Signals | null
}

export interface Launched {
  app: ElectronApplication
  win: Page
  userData: string
  /** The Electron main process's own pid (what its lifecycle log records). */
  pid: number
  /** The launched process's exit code and signal, as the OS reports them. */
  exited: Promise<Exit>
  /** Uncaught errors and unhandled rejections in the page. */
  pageErrors: string[]
  /** The last 64 KiB main and its children wrote to stderr after the launch returned, for `diagnoseLinger`. */
  stderr: () => string
}

/** Observe intended OS handoffs without opening a real browser or mail client. The stub exists only in this test process. */
export async function stubExternal(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const state = globalThis as unknown as { externalCalls: string[] }
    state.externalCalls = []
    shell.openExternal = async (url) => { state.externalCalls.push(url) }
  })
  return () => app.evaluate(() => (globalThis as unknown as { externalCalls: string[] }).externalCalls)
}

const running = new Set<Launched>()
/** Other launches to finish when the test ends (the packaged build's, from packaged.ts). */
export const cleanups = new Set<() => Promise<unknown>>()

/** Playwright's `test`, plus: every launch a test leaves open is finished when it ends, pass or fail. */
export const test = base.extend<{ finishLaunches: void }>({
  finishLaunches: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
    async ({}, use, testInfo) => {
      await use()
      // A failed test keeps what each still-running window showed, and its size, display and focus, for hosted runs.
      if (testInfo.status !== testInfo.expectedStatus) {
        let n = 0
        for (const l of running) {
          const at = n++
          await l.win.screenshot({ path: testInfo.outputPath(`failure-${at}.png`), timeout: 5000 }).catch(() => {})
          const probe = l.win.evaluate(() => ({ inner: [innerWidth, innerHeight], screen: [screen.width, screen.height], ratio: devicePixelRatio, focus: document.hasFocus() }))
          const page = await Promise.race([probe, new Promise<string>((ok) => setTimeout(() => ok('timed out after 5 s'), 5000))]).catch((e: unknown) => String(e))
          const main = await l.app.browserWindow(l.win).then(handle => l.app.evaluate(({ screen }, w) => {
            return { bounds: w?.getBounds(), content: w?.getContentBounds(), focused: w?.isFocused(), workArea: screen.getPrimaryDisplay().workArea, scale: screen.getPrimaryDisplay().scaleFactor }
          }, handle)).catch((e: unknown) => String(e))
          writeFileSync(testInfo.outputPath(`failure-${at}.json`), JSON.stringify({ page, main }, null, 2))
        }
      }
      const errors: unknown[] = []
      for (const l of running) await finish(l).catch((e: unknown) => errors.push(e)) // one launch's failure doesn't strand the rest
      for (const cleanup of cleanups) await cleanup().catch(() => {}) // each removes itself, which a Set allows mid-loop
      if (errors.length) throw errors[0]
    },
    { auto: true }
  ]
})

/**
 * `hooks` launches the test-hooks build (`npm run build:hooks`, plan m8), with `env` added to the environment.
 * A blank launch (the main frame is on Chromium's error page, issue 107) is logged, closed and launched again on the
 * same profile, twice at most; the third is returned as it is. `treatFirstAsBlank` makes the first attempt count as
 * blank, to test that path (the real failure only happens on hosted Linux).
 */
export async function launch(opts: { file?: string | string[]; userData?: string; netlog?: string; hooks?: boolean; controlledAccessibility?: boolean; env?: Record<string, string>; treatFirstAsBlank?: boolean } = {}, attempt = 1): Promise<Launched> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'typose-e2e-'))
  const args = [opts.hooks ? join(APP_DIR, 'out-hooks/main/index.js') : APP_DIR, `--user-data-dir=${userData}`]
  // Windows otherwise auto-enables accessibility after a document opens. The test explicitly switches both native modes.
  if (process.platform === 'win32' && opts.controlledAccessibility) args.push('--disable-renderer-accessibility')
  if (opts.netlog) args.push(`--log-net-log=${opts.netlog}`)
  if (opts.file) args.push(...(Array.isArray(opts.file) ? opts.file : [opts.file]))
  const app = await electron.launch({ args, ...(opts.env ? { env: { ...process.env, ...opts.env } as Record<string, string> } : {}) })
  const proc = app.process()
  // Playwright reads this stream too; a listener of our own changes nothing for it.
  let stderr = ''
  proc.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-65_536)))
  const exited = new Promise<Exit>((ok) => {
    if (proc.exitCode !== null) ok({ code: proc.exitCode, signal: proc.signalCode })
    else proc.once('exit', (code, signal) => ok({ code, signal }))
  })
  const pid = await app.evaluate(() => process.pid)
  // The app window is the first: main makes its drawing window (app/main/draw.ts) only once this page asks for a diagram.
  // Main-side code finds it through `app.browserWindow(win)`, never by its place in `BrowserWindow.getAllWindows()`.
  const win = await app.firstWindow().catch(async (e: unknown) => {
    // Killed, so it can't hold up the worker's teardown, as twice in main-macos run 40067408502; and its evidence kept.
    // Only while it runs: once it has exited, its pid may be another process's.
    if (proc.exitCode === null && proc.signalCode === null) kill(pid)
    keepEvidence(userData, pid, await exited, false)
    throw e
  })
  // The first navigation has committed once the page has left about:blank; a healthy page is typose://app/…, a failed
  // load commits chrome-error://. Only that URL is judged blank, so a healthy launch can't be; if the page never leaves
  // about:blank this times out and the launch is returned as it is. It waits for the commit, not for `load`: a test that
  // hooks main before the page can ask (open-paths' hookedStartup) needs the launch back before did-finish-load.
  await win.waitForURL((u) => u.protocol !== 'about:', { timeout: 15_000, waitUntil: 'commit' }).catch(() => {})
  const url = win.url()
  if (attempt <= 2 && (url.startsWith('chrome-error:') || (opts.treatFirstAsBlank && attempt === 1))) {
    const perf = await Promise.race([app.evaluate(() => typeof performance), new Promise<string>((ok) => setTimeout(() => ok('timed out'), 5000))]).catch((e: unknown) => `evaluate threw ${String(e)}`)
    console.log(`e2e blank launch: attempt ${attempt} of 3, pid ${pid}, url ${url}, main process performance: ${perf}`)
    await finish({ app, win, userData, pid, exited, pageErrors: [], stderr: () => stderr }, true) // keeps its lifecycle log and the profile
    return launch({ ...opts, userData, treatFirstAsBlank: false }, attempt + 1)
  }
  const pageErrors: string[] = []
  win.on('pageerror', (e) => pageErrors.push(e.message))
  const l = { app, win, userData, pid, exited, pageErrors, stderr: () => stderr }
  running.add(l)
  return l
}

/** Main's own pid, not the launched process's: on Windows, Playwright launches Electron through a shell. */
function kill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
}

/**
 * Closes the app if it's still up, then keeps the run's evidence in the test's output directory: the exit status,
 * the lifecycle log and any crash dumps. Deletes the private profile unless `keep` (a relaunch reuses it). An app
 * that hasn't exited 15 s after its close, as one didn't in main-macos run 40070774628, fails the test, once
 * `diagnoseLinger` has recorded what it was doing; it is killed unless it ends by itself (`exitedMeanwhile`). On a hosted
 * macOS or Windows runner the mild form is recorded as an annotation instead (`settleLinger`).
 */
export async function finish(l: Launched, keep = false): Promise<Exit> {
  running.delete(l)
  const closing = l.app.close().catch(() => {})
  const closed = await Promise.race([l.exited, new Promise<null>((ok) => setTimeout(() => ok(null), 15_000))])
  const lingered = closed ? null : diagnoseLinger(l.pid, l.userData, l.stderr())
  const meanwhile = lingered ? await exitedMeanwhile(l.exited, lingered) : null // once it has exited, its pid may be another process's
  const exit = closed ?? meanwhile ?? (kill(l.pid), await l.exited)
  await closing
  keepEvidence(l.userData, l.pid, exit, keep)
  if (lingered) settleLinger(lingered, meanwhile, l.stderr())
  return exit
}

/** Copies a run's exit status, lifecycle log and any dumps into the test's output; deletes the profile unless `keep`. */
export function keepEvidence(userData: string, pid: number, exit: Exit, keep: boolean): void {
  const out = base.info().outputPath()
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, `exit-${pid}.json`), JSON.stringify(exit)) // one test may launch twice
  for (const name of ['lifecycle.jsonl', 'lifecycle.1.jsonl']) {
    const log = join(userData, 'logs', name)
    if (existsSync(log)) copyFileSync(log, join(out, `${pid}-${name}`))
  }
  for (const dump of dumps(userData)) copyFileSync(dump, join(out, basename(dump)))
  if (!keep) rmSync(userData, { recursive: true, force: true })
}

/** Crashpad dumps under a profile. */
export function dumps(userData: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) walk(path)
      else if (e.name.endsWith('.dmp')) found.push(path)
    }
  }
  walk(join(userData, 'Crashpad'))
  return found
}

/**
 * Gives the window the OS's focus and waits until it and its page have it. Tests of keys a menu would take, or of
 * UIA's keyboard focus, need it to be able to fail (PR 7's review).
 */
export async function osFocus(l: Launched): Promise<void> {
  const appWindow = await l.app.browserWindow(l.win)
  await appWindow.evaluate(w => w.focus())
  await expect
    .poll(() =>
      appWindow.evaluate(w => {
        return w.isFocused() && w.webContents.isFocused()
      })
    )
    .toBe(true)
}

/** A key as the OS delivers it, through the page and then a menu's accelerators. Playwright's keyboard goes through
 *  CDP, which never reaches the accelerators. */
export const pressAsOS = async (l: Launched, keyCode: string, modifiers: ('control' | 'meta' | 'shift')[]) =>
  (await l.app.browserWindow(l.win)).evaluate(
    (w, { keyCode, modifiers }) => {
      const contents = w.webContents
      for (const type of ['keyDown', 'char', 'keyUp'] as const)
        if (type !== 'char' || keyCode.length === 1) contents.sendInputEvent({ type, keyCode: type === 'char' ? keyCode.toLowerCase() : keyCode, modifiers })
    },
    { keyCode, modifiers }
  )

/**
 * Open file… (or, with `channel` 'folder-dialog', Open folder…) without the OS dialog, which must never open on the
 * desktop the tests run on: main's handler is replaced by one that answers `path` and counts its calls
 * (`globalThis.dialogCalls`), and the dialog itself rejects.
 */
export async function stubOpenDialog(app: ElectronApplication, path: string, channel = 'open-dialog'): Promise<void> {
  await app.evaluate(({ dialog, ipcMain }, { path, channel }) => {
    dialog.showOpenDialog = () => Promise.reject(new Error('the real dialog was reached'))
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, () => {
      ;(globalThis as { dialogCalls?: number }).dialogCalls = ((globalThis as { dialogCalls?: number }).dialogCalls ?? 0) + 1
      return path
    })
  }, { path, channel })
  await expect(app.evaluate(({ dialog }) => dialog.showOpenDialog({}))).rejects.toThrow('the real dialog was reached')
}

/** The card (or page) is showing a file's lines once its first row has text. */
export async function waitOpen(win: Page | Locator): Promise<void> {
  await expect(win.locator('.vl-row .text').first()).toBeAttached({ timeout: 30_000 })
}

/** The Markdown view in `scope` (a page or a card) has rendered: its scroller reports ready. */
export async function waitRendered(scope: Page | Locator, timeout = 60_000): Promise<void> {
  await expect(scope.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout })
}

/** Waits until the index reports done and the status has nothing more to say (its `data-lines`), and returns the count. */
export async function waitIndexed(win: Page | Locator, timeout = 120_000): Promise<number> {
  const status = win.locator('.card-status')
  await expect(status).toHaveAttribute('data-lines', /^\d+$/, { timeout })
  return Number(await status.getAttribute('data-lines'))
}

/** File info (ⓘ), where the card's line count and encoding are: opens it, waits for each line (a string is the whole
 *  of one), and closes it, which leaves the focus on ⓘ. */
export async function expectInfo(scope: Page | Locator, ...lines: (string | RegExp)[]): Promise<void> {
  const page = 'keyboard' in scope ? scope : scope.page()
  await scope.getByRole('button', { name: 'File info', exact: true }).click()
  const info = page.getByRole('dialog', { name: /file info$/i })
  for (const line of lines) await expect(info.getByText(line, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(info).toHaveCount(0)
}

export type LifecycleRecord = { event: string; [k: string]: unknown }

/** Lifecycle records from a profile's log (plan C9). */
export function lifecycle(userData: string): LifecycleRecord[] {
  const text = readFileSync(join(userData, 'logs', 'lifecycle.jsonl'), 'utf8')
  return text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as LifecycleRecord)
}

/** Kills the newest session's core host by its pid; returns the session and when (wall clock). */
export function killCore(l: Launched): { session: number; at: number } {
  const spawned = lifecycle(l.userData).filter((r) => r.event === 'utility-spawn').at(-1)!
  const at = Date.now()
  process.kill(spawned.utilityPid as number)
  return { session: spawned.session as number, at }
}

/** axe-core on the page: every violation, of any impact, as `impact id: targets`. */
export async function axe(win: Page): Promise<string[]> {
  // Legacy mode: the default run opens a second page for its final step, which Electron's context refuses (spike B).
  const { violations } = await new AxeBuilder({ page: win }).setLegacyMode().analyze()
  return violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)
}

/** Runs the fixtures-gen binary (release build) from the core workspace. */
export function fixturesGen(...args: string[]): void {
  execFileSync('cargo', ['run', '--release', '-q', '-p', 'fixtures-gen', '--', ...args], { cwd: resolve(__dirname, '../core'), stdio: 'inherit' })
}

/** Runs a command by its label through the palette, which every OS has (macOS has no in-window menu bar). */
export async function runCommand(win: Page, label: string): Promise<void> {
  const search = win.getByRole('combobox', { name: 'Search commands' })
  // App adds its key handler in a mount effect, after `typoseTest` exists, so a press straight after launch can be
  // lost. Pressing again is safe: Ctrl+K on an open palette changes nothing.
  await expect(async () => {
    await win.keyboard.press('ControlOrMeta+K')
    await expect(search).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  await search.fill(label)
  await win.keyboard.press('Enter')
}

/**
 * Holds the page core client's reply to `method` (every call, or only the first when `once`) until the test calls
 * `window[name]()`; the test waits for it with `typeof window[name] === 'function'`. Test-hooks build only.
 */
export async function holdReply(win: Page, method: string, name: string, once = false): Promise<void> {
  await win.evaluate(({ method, name, once }) => {
    const core = (window as unknown as { typoseTest: TestHooks }).typoseTest.core
    const call = core.call.bind(core)
    let first = true
    core.call = async (m, params) => {
      const reply = await call(m, params)
      if (m === method && (first || !once)) {
        first = false
        await new Promise<void>((done) => { (window as unknown as Record<string, () => void>)[name] = done })
      }
      return reply
    }
  }, { method, name, once })
}

/** Main's clipboard writes, recorded instead of reaching the system clipboard (the user's is private). */
export async function recordClipboard(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (value: string) => { const g = globalThis as { copied?: string[] }; g.copied = [...g.copied ?? [], value] }
  })
  return () => app.evaluate(() => (globalThis as { copied?: string[] }).copied ?? [])
}

/** Runs netlog-assert.mjs on a log, as CI does; `allow` narrows its default schemes (typose, data, blob). */
export function assertNetLog(log: string, allow?: string[]): string {
  expect(statSync(log).size).toBeGreaterThan(0) // a NetLog always holds metadata; emptiness isn't the test
  const run = spawnSync(process.execPath, [join(__dirname, 'netlog-assert.mjs'), log, ...(allow ? ['--allow', allow.join(',')] : [])], { encoding: 'utf8' })
  expect(run.status, run.stdout + run.stderr).toBe(0)
  return run.stdout
}

export function fixture(name: string, bytes: string | Uint8Array): string {
  mkdirSync(FIXTURES, { recursive: true })
  const path = join(FIXTURES, name)
  writeFileSync(path, bytes)
  return path
}

/**
 * A file of `size` bytes that takes almost no disk: `head`, then zeros, which a sparse file doesn't store. The index
 * still reads every byte of it (zeros, a single long line). On Windows the file is marked sparse first (FSCTL_SET_SPARSE,
 * through fsutil, which needs no elevation); elsewhere growing a file with truncate leaves a hole.
 */
export function sparseFixture(name: string, size: number, head: string): string {
  const path = fixture(name, head)
  if (process.platform === 'win32') {
    const run = spawnSync('fsutil', ['sparse', 'setflag', path], { encoding: 'utf8' })
    expect(run.status, run.stdout + run.stderr).toBe(0)
  }
  truncateSync(path, size)
  return path
}

/** The test-hooks build's `window.typoseTest` (plan m8): the core client, its hooks' state, and App's close. */
export interface TestHooks {
  core: { call(method: string, params: object): Promise<unknown> }
  client: {
    holding: number
    held: (() => void)[]
    maxPendingPages: number
    aborts: number
    gone: { at: number; rejected: number; methods: string[] } | null
    pending: () => number
    dropped: ('event' | 'response')[]
    /** The mounted Rendered lens, when one is. */
    rendered: (() => { units: number; htmlBytes: number; nodes: number; noteUnits: number; reserved: number; rawReserved: number; retiredReserved: number; totalReserved: number; blocks: number; appended: number; copyAll?: boolean }) | null
    /** The mounted Raw lens's cached items, when one is. */
    items: (() => { key: number | string; text: string }[]) | null
  }
  app: { close?: () => void; workspace: () => { held: number; peakBytes: number; settled: boolean } | null }
}

/** The mounted Raw lens's cached items, on the test-hooks build: whole pieces, which Z66 shows over rows (PR 6b). */
export const cachedItems = (win: Page): Promise<{ key: number | string; text: string }[]> =>
  win.evaluate(() => (window as unknown as { typoseTest: TestHooks }).typoseTest.client.items?.() ?? [])

/** The core host's debug stats, on the test-hooks build (plan C5, C6). */
export const debugStats = (win: Page, params: { gc?: boolean; resetHigh?: boolean; limit?: number } = {}): Promise<DebugStats> =>
  win.evaluate((p) => (window as unknown as { typoseTest: TestHooks }).typoseTest.core.call('debugStats', p) as Promise<DebugStats>, params)

/** An empty window can retain history. Clear it, then distinguish the host's paid table capacities from leaked readers. */
export async function expectReleasedDocuments(win: Page): Promise<void> {
  const owner = [...running].find(run => run.win === win)
  if (!owner) throw new Error('Expected an owned Electron window')
  // Some probes initiate Close through a synchronous input hook. Wait until its history entry is published.
  await expect(win.locator('.file-tab')).toHaveCount(0)
  await (await owner.app.browserWindow(win)).evaluate(w => w.webContents.send('command', 'clear-closed'))
  await expect.poll(async () => {
    const stats = await debugStats(win, { gc: true })
    return { docs: stats.docs, jobs: stats.jobs, tasks: stats.tasks, handles: stats.handles, saved: stats.saved.tickets,
      views: stats.surfaces?.views, pending: stats.surfaces?.pending, workspace: stats.surfaces?.workspaceBytes,
      unaccounted: stats.ledger.used - stats.ledger.pool - stats.saved.hostBytes - (stats.surfaces?.hostBytes ?? 0) }
  }).toEqual({ docs: 0, jobs: 0, tasks: 0, handles: 0, saved: 0, views: 0, pending: 0, workspace: 0, unaccounted: 0 })
}

/** Non-lens cache charges: the renderer's bank and distinct native-host table capacities. */
export const workspaceHeld = async (win: Page): Promise<number> => {
  const held = await win.evaluate(() => {
    const bank = (window as unknown as { typoseTest: TestHooks }).typoseTest.app.workspace()
    if (!bank?.settled) throw new Error('workspace reservation is not settled')
    return bank.held
  })
  const stats = await debugStats(win)
  expect(stats.surfaces?.workspaceBytes).toBe(held)
  return held + stats.surfaces!.hostBytes + stats.saved.hostBytes
}

/** The rows on screen, top to bottom: their line numbers (from the gutter) and their text. */
export async function visibleRows(win: Page): Promise<{ line: number; text: string }[]> {
  return win.evaluate(() => {
    const box = document.querySelector('.vl-scroller')!.getBoundingClientRect()
    return [...document.querySelectorAll<HTMLElement>('.vl-row')]
      .map((el) => ({ el, top: el.getBoundingClientRect().top }))
      .filter(({ top }) => top >= box.top - 1 && top < box.bottom - 1)
      .sort((a, b) => a.top - b.top)
      .map(({ el }) => ({ line: Number(el.querySelector('.gutter')!.textContent), text: el.querySelector('.text')?.textContent ?? '' }))
  })
}

/** Opens the title bar's `menu` (File, Edit, View or Help; Windows and Linux, as macOS's menus are native) and picks
 *  its row named `row`. */
export async function menuCommand(win: Page, menu: string, row: string): Promise<void> {
  await win.getByRole('menubar').getByRole('menuitem', { name: menu, exact: true }).click()
  await win.getByRole('menu', { name: menu, exact: true }).getByRole('menuitem', { name: row, exact: true }).click()
}
