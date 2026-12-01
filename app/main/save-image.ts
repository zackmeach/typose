// Save image as… (brief §5.2): the one file Typose writes where the user chooses, a new PNG. The page sends the bytes and
// a name to suggest; main checks both, asks the system's save dialog, and writes only the path chosen there, once.
import { MAX_PNG_BYTES, type HandoffResult } from '../shared/protocol'
import { fromMainApp, type AppWindow, type Caller } from './external'

export interface SaveDeps {
  /** Spends the token the preload armed on a trusted press of a `data-handoff` control (`gestures` in handoff.ts). */
  takeGesture(token: unknown): boolean
  /** The save dialog, parented to the window, suggesting `name`: the path chosen, or undefined on cancel. */
  choose(name: string): Promise<string | undefined>
  write(path: string, bytes: Uint8Array): Promise<void>
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// oxlint-disable-next-line no-control-regex -- Control characters never reach a file name.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/g
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i

/**
 * `suggested` as a plain base name ending in `.png`: its last path segment, without characters Windows refuses in a
 * name, at most 100 characters, with no leading or trailing dot or space, and never a device name (`NUL.png` is NUL);
 * `image.png` when nothing is left. Only a suggestion: the dialog's own folder and the user's answer decide the path.
 */
export function pngName(suggested: unknown): string {
  const last = (typeof suggested === 'string' ? suggested : '').split(/[\\/]/).pop() ?? ''
  const stem = Array.from(last.replace(UNSAFE, '').replace(/\.png$/i, '').slice(0, 400)).slice(0, 100).join('').replace(/^[. ]+|[. ]+$/g, '')
  return `${stem && !DEVICE.test(stem) ? stem : 'image'}.png`
}

const refuse = (reason: string): HandoffResult => ({ ok: false, reason })

/** The page's `saveImage(png, name)` with the preload's token: `args` is exactly [bytes, name, token]. */
export async function saveImage(win: AppWindow, event: Caller, args: unknown[], deps: SaveDeps): Promise<HandoffResult> {
  if (!fromMainApp(win, event) || args.length !== 3) return refuse('Save refused')
  const [bytes, name, token] = args
  // Spent first, as a hand-off's is: a malformed call still uses up the press.
  if (!deps.takeGesture(token)) return refuse('Saving needs a click or key press on a Typose control')
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PNG_BYTES) return refuse('Save refused · not an image of at most 16 MiB')
  if (SIGNATURE.some((byte, i) => bytes[i] !== byte)) return refuse('Save refused · not a PNG image')
  let path: string | undefined
  try {
    path = await deps.choose(pngName(name))
  } catch (e) {
    return refuse(`Save failed · ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!path) return refuse('') // cancelled: nothing is written, and nothing is said
  // The bytes are a page's: they're written only as a PNG, never under a name the OS would run or open as something else.
  if (!/\.png$/i.test(path)) return refuse('Save refused · the file name must end in .png')
  try {
    await deps.write(path, bytes)
    return { ok: true }
  } catch (e) {
    return refuse(`Save failed · ${e instanceof Error ? e.message : String(e)}`)
  }
}
