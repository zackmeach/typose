// Z79's hand-offs to the OS: Show in Explorer and Open with…, and Copy path on a Rendered image. The page only names what
// Typose holds; main (or the core host, for main) turns that into a path, and checks the path before any shell call or
// clipboard write.
import { posix, win32 } from 'node:path'
import { canOpen, extension, isExecutable, isWarned, openWithLabel } from '../shared/handoff'
import type { HandoffResult } from '../shared/protocol'

/** `warned`: Open with… from the warning sheet, the only action that takes a `WARNED` type, and only those. */
export type HandoffAction = 'show' | 'open' | 'copy' | 'warned'

export interface HandoffDeps {
  /** Spends the token the preload armed on a trusted press of a hand-off control (`gestures`). */
  takeGesture(token: unknown): boolean
  /** Paths main itself handed the page: a launch's, a second instance's, macOS's open-file, Open file…'s. */
  granted: ReadonlySet<string>
  /** The core host's path for a document, folder entry or link it holds; rejects with its refusal. */
  resolve(subject: unknown): Promise<string>
  platform: NodeJS.Platform
  /** Windows' PATHEXT, added to the shared list. */
  pathext: string
  isDirectory(path: string): Promise<boolean>
  /** fs.promises.lstat, which never follows a link: whether `path` itself is a symbolic link or junction. A folder a
   *  volume is mounted in reads as a plain folder; Windows mounts only local volumes there. */
  isLink(path: string): Promise<boolean>
  /** fs.promises.realpath, on Windows: the file's long name, for a path that may use a short (8.3) alias. */
  longName(path: string): Promise<string>
  show(path: string): void
  /** shell.openPath, Linux's Open with default app: an error message, or '' once the OS took it. */
  open(path: string): Promise<string>
  /** Main's clipboard: the checked path as plain text. */
  copy(path: string): void
  /** child_process.execFile: settles once the program exits, and rejects only if it can't start. */
  run(program: string, args: readonly string[], options: typeof RUN & { cwd?: string }): Promise<{ code: number; stdout: string; stderr: string }>
  /** Windows' %SystemRoot%, whose System32 holds rundll32: `C:\Windows` when unset or empty. */
  systemRoot: string | undefined
}

/** How Open with… starts a program: never through a shell, and on Windows with the command line exactly as written. */
const RUN = { shell: false, windowsVerbatimArguments: true } as const

/** The longest path Windows' Open-with dialog is handed: MAX_PATH less its terminating NUL. */
const OPEN_AS_MAX = 259

/**
 * rundll32's arguments for Windows' own Open-with dialog. rundll32 hands shell32's OpenAs_RunDLL the rest of its command
 * line, as written, and the dialog takes all of it as the file's name: so the path is passed whole, never quoted or
 * escaped. `pathRefusal` has already made it start with its drive and hold no control character and no name ending in a
 * dot or space, and the caller keeps it within `OPEN_AS_MAX`.
 */
const openAsArguments = (path: string): string[] => ['shell32.dll,OpenAs_RunDLL ' + path]

/** macOS's application chooser, every app as Finder's Open With › Other… lists them. A fixed script: the file never reaches it. */
const CHOOSE_APP = ['-e', 'POSIX path of (choose application as alias)']

// oxlint-disable-next-line no-control-regex -- Control characters never reach the OS.
const controls = /[\u0000-\u001f\u007f-\u009f]/

/**
 * Why a path can't go to the OS at all, or null: only a plain local absolute path can (no UNC, `\\?\`, `\\.\` or stream),
 * already in normal form. Windows resolves `.` and `..` and drops a name's trailing dots and spaces when it opens a path,
 * so `setup.bat\.` or `setup.bat. ` would run as `setup.bat`: the name the OS acts on must be the name checked.
 */
export function pathRefusal(path: string, platform: NodeJS.Platform): string | null {
  if (path.length === 0 || path.length > 32_767 || controls.test(path)) return 'Typose can’t hand off this path'
  if (/^[\\/]{2}/.test(path)) return 'Typose doesn’t hand off network or device paths'
  const windows = platform === 'win32'
  const local = windows ? /^[a-z]:[\\/]/i.test(path) && !path.includes(':', 2) : path.startsWith('/')
  if (!local) return 'Typose hands off only local paths'
  const names = path.slice(windows ? 3 : 1).split(windows ? /[\\/]/ : '/')
  const odd = names.some((name) => !name.trim() || name === '.' || name === '..' || (windows && /[. ]$/.test(name)))
  return odd || (windows ? win32 : posix).normalize(path).toLowerCase() !== path.toLowerCase() ? 'Typose hands off only plain file paths' : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * One-shot user activation. The preload arms a token on a trusted click or Enter/Space on a `data-handoff` control;
 * one hand-off spends it within a second. Page script can't press for the user, nor read the preload's token.
 */
export function gestures(now: () => number = () => performance.now()) {
  let armed: { token: string; at: number } | undefined
  return {
    arm(token: unknown): void { armed = typeof token === 'string' && UUID.test(token) ? { token, at: now() } : undefined },
    take(token: unknown): boolean {
      const spent = armed
      armed = undefined
      return !!spent && spent.token === token && now() - spent.at <= 1000
    }
  }
}

const refuse = (reason: string): HandoffResult => ({ ok: false, reason })
const message = (e: unknown) => e instanceof Error ? e.message : String(e)

/** Types Linux's file type database has no name rule for: the default app would be picked by the file's contents. */
const BY_CONTENT = new Set(['.jsonc', '.jsonl', '.ndjson'])

/** Why Open with… won't take a file by its name, or null: the program list, then the warned types, which only `warned`
 *  takes, then the allowlist, which on Linux leaves out the types whose app is picked by their contents. */
function openRefusal(action: HandoffAction, path: string, deps: Pick<HandoffDeps, 'pathext' | 'platform'>): string | null {
  if (isExecutable(path, deps.pathext)) return 'Typose won’t open programs or scripts · show the file in its folder instead'
  if (action === 'warned') return isWarned(path) ? null : 'Only HTML, SVG and XML files are handed off from the warning'
  if (isWarned(path)) return 'HTML, SVG and XML files can run scripts · Typose hands them off only after a warning'
  if (!canOpen(path)) return 'Typose only hands off documents and media. You can show the file in its folder instead.'
  return deps.platform === 'linux' && BY_CONTENT.has(extension(path))
    ? 'Typose doesn’t hand off JSONC, JSONL or NDJSON files on Linux, where their app is picked by their contents · show the file in its folder instead'
    : null
}

/**
 * Whether a part of `path` is a symbolic link or junction, which could lead anywhere, a network share included. Each
 * part is looked at with lstat from the top down, so nothing follows a link on the way; the walk stops at the first.
 * `pathRefusal` has already made the path absolute, plain, and written with one separator.
 */
async function throughLink(path: string, deps: Pick<HandoffDeps, 'platform' | 'isLink'>): Promise<boolean> {
  const [sep, top] = deps.platform === 'win32' ? ['\\', 3] : ['/', 1]
  for (let end = path.indexOf(sep, top); ; end = path.indexOf(sep, end + 1)) {
    if (await deps.isLink(end < 0 ? path : path.slice(0, end))) return true
    if (end < 0) return false
  }
}

/** What a look at the disk that failed says: the card's words for a missing file, else plain words with the OS's code. */
function diskRefusal(e: unknown, path: string): string {
  const code = (e as { code?: unknown } | null)?.code
  return code === 'ENOENT' ? `File not found at ${path}` : typeof code === 'string' ? `Typose couldn’t look at this file on disk (${code})` : message(e)
}

/** The caller is already checked (the app's main frame). `args` is exactly what the preload sent: subject, token. */
export async function handOff(action: HandoffAction, args: unknown[], deps: HandoffDeps): Promise<HandoffResult> {
  if (args.length !== 2 || !deps.takeGesture(args[1])) return refuse('Hand-offs need a click or key press on a Typose control')
  const subject = args[0] as Record<string, unknown> | null
  if (typeof subject !== 'object' || subject === null || Array.isArray(subject)) return refuse('Not a file Typose holds')
  let path: string
  /** A sidebar entry or a link: a place the user never opened by hand, walked for links before anything follows it. */
  let linked = false
  if (Object.hasOwn(subject, 'path')) {
    if (typeof subject.path !== 'string' || !deps.granted.has(subject.path)) return refuse('Not a file Typose holds')
    path = subject.path
  } else {
    // Only the fields the core host reads cross to it; an image's `src` only for Copy path.
    const { entry, session, doc, gen, href, src } = subject
    linked = entry !== undefined || (action !== 'copy' && href !== undefined)
    try { path = await deps.resolve(entry !== undefined ? { entry } : action === 'copy' ? { session, doc, gen, src } : { session, doc, gen, href }) }
    catch (e) { return refuse(`Not a file Typose holds · ${message(e)}`) }
  }
  // Open with… takes only the allowlist; the program and script list stays as a second check with its own message.
  const why = pathRefusal(path, deps.platform) ?? (action === 'open' || action === 'warned' ? openRefusal(action, path, deps) : null)
  if (why) return refuse(why)
  const label = openWithLabel(deps.platform === 'win32' || deps.platform === 'darwin')
  try {
    if (linked && await throughLink(path, deps)) return refuse('Typose doesn’t hand off a file reached through a symbolic link or junction')
    if (action === 'copy') deps.copy(path)
    else if (action === 'show') deps.show(path)
    else {
      // A short (8.3) name's extension can differ from the real name's, which is checked too.
      const long = deps.platform === 'win32' ? openRefusal(action, await deps.longName(path), deps) : null
      if (long) return refuse(long)
      if (await deps.isDirectory(path)) return refuse(`${label} opens files, not folders`)
      const error = await openWith(path, label, deps)
      if (error) return refuse(error)
    }
    return { ok: true }
  } catch (e) {
    return refuse(diskRefusal(e, path))
  }
}

/**
 * Open with…, once every check above has passed: Windows' own Open-with dialog for the file; on macOS the system's
 * application chooser, then the file opened in the app chosen; elsewhere the default app. '' when handed off or
 * cancelled in the chooser, else what went wrong.
 */
async function openWith(path: string, label: string, deps: HandoffDeps): Promise<string> {
  if (deps.platform !== 'win32' && deps.platform !== 'darwin') return deps.open(path)
  if (deps.platform === 'win32' && path.length > OPEN_AS_MAX)
    return `${label} takes paths of up to ${OPEN_AS_MAX} characters · show the file in its folder instead`
  const failed = (why: string) => `${label} didn’t start · ${why}`
  try {
    if (deps.platform === 'win32') {
      // rundll32 starts in System32, and only from a drive-absolute folder: never one found from the working directory.
      const system32 = win32.join(deps.systemRoot || 'C:\\Windows', 'System32')
      if (!/^[a-z]:\\/i.test(system32)) return failed('%SystemRoot% isn’t an absolute path')
      await deps.run(win32.join(system32, 'rundll32.exe'), openAsArguments(path), { ...RUN, cwd: system32 })
      return ''
    }
    const chosen = await deps.run('/usr/bin/osascript', CHOOSE_APP, RUN)
    if (chosen.code !== 0) return chosen.stderr.includes('(-128)') ? '' : failed(chosen.stderr.trim() || `the chooser exited with ${chosen.code}`)
    const app = chosen.stdout.replace(/\n$/, '')
    if (!app.startsWith('/') || controls.test(app)) return failed('the chooser named no app')
    const opened = await deps.run('/usr/bin/open', ['-a', app, path], RUN)
    return opened.code === 0 ? '' : failed(opened.stderr.trim() || `open exited with ${opened.code}`)
  } catch (e) {
    return failed(message(e))
  }
}
