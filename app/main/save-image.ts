// Save image as… (brief §5.2): the one file Typose writes where the user chooses, a new PNG. The press on the menu item
// opens one save at once (`saveSlots`); the page then sends the bytes and a name to suggest, main checks both, asks the
// system's save dialog, and writes only the path chosen there, once.
import { MAX_PNG_BYTES, type HandoffResult } from '../shared/protocol'
import { fromMainApp, type AppWindow, type Caller } from './external'

export interface SaveDeps {
  /** Spends the save `saveSlots` opened for this frame and this slot id: true once, then false. */
  takeSlot(frame: unknown, slot: unknown): boolean
  /** The save dialog, parented to the window, suggesting `name`: the path chosen, or undefined on cancel. */
  choose(name: string): Promise<string | undefined>
  write(path: string, bytes: Uint8Array): Promise<void>
}

/**
 * How long a save the press opened waits for its bytes. A diagram's PNG took up to 7 s to draw (a canvas past 16,384 px
 * a side), and a Save waits behind a Copy as image in the same queue; a minute leaves a machine several times slower room
 * for both. The dialog still asks the user, and the next press replaces the save.
 */
export const SAVE_SLOT_MS = 60_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * One save at a time, opened by the press on Save image as… or Save as image…: `open` spends the hand-off token the
 * preload armed for that press (`gestures` in handoff.ts, its usual second), so the drawing may take longer than the
 * token lives, and the same press can't also drive a hand-off. `take` spends the save for the frame that opened it, with
 * the page's slot id, within `SAVE_SLOT_MS`; any other `take` spends it too.
 */
export function saveSlots(takeGesture: (token: unknown) => boolean, now: () => number = () => performance.now()) {
  let opened: { frame: unknown; slot: string; at: number } | undefined
  return {
    open(frame: unknown, token: unknown, slot: unknown): void {
      opened = takeGesture(token) && typeof slot === 'string' && UUID.test(slot) ? { frame, slot, at: now() } : undefined
    },
    take(frame: unknown, slot: unknown): boolean {
      const spent = opened
      opened = undefined
      return !!spent && spent.frame === frame && spent.slot === slot && now() - spent.at <= SAVE_SLOT_MS
    }
  }
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// oxlint-disable-next-line no-control-regex -- Control characters never reach a file name.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\p{Cf}]/gu
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i

/**
 * `suggested` as a plain base name ending in `.png`: its last path segment, without characters Windows refuses in a
 * name or invisible format characters (a direction override would show another extension), at most 100 characters,
 * with no leading or trailing dot or space, and never a device name (`NUL.png` is NUL); `image.png` when nothing is
 * left. Only a suggestion: the dialog's own folder and the user's answer decide the path.
 */
export function pngName(suggested: unknown): string {
  const last = (typeof suggested === 'string' ? suggested : '').split(/[\\/]/).pop() ?? ''
  const stem = Array.from(last.replace(UNSAFE, '').replace(/\.png$/i, '').slice(0, 400)).slice(0, 100).join('').replace(/^[. ]+|[. ]+$/g, '')
  return `${stem && !DEVICE.test(stem) ? stem : 'image'}.png`
}

const refuse = (reason: string): HandoffResult => ({ ok: false, reason })

/** The page's `saveImage(png, name, slot)`: `args` is exactly [bytes, name, slot]. */
export async function saveImage(win: AppWindow, event: Caller, args: unknown[], deps: SaveDeps): Promise<HandoffResult> {
  if (!fromMainApp(win, event) || args.length !== 3) return refuse('Save refused')
  const [bytes, name, slot] = args
  // Spent first, as a hand-off's token is: a malformed call still uses up the press.
  if (!deps.takeSlot(event.senderFrame, slot)) return refuse('Saving needs a click or key press on a Typose control')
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
    // The error's code, not its message: the message names the path, which the page never learns.
    const code = (e as { code?: unknown } | null)?.code
    return refuse(`Save failed · ${typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'the file could not be written'}`)
  }
}
