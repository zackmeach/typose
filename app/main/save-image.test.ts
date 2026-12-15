import { describe, expect, it, vi } from 'vitest'
import { MAX_PNG_BYTES } from '../shared/protocol'
import { gestures, handOff } from './handoff'
import { SAVE_SLOT_MS, pngName, saveImage, saveSlots } from './save-image'

const TOKEN = '0a1b2c3d-0000-4000-8000-00000000000e'
const SLOT = '1b2c3d4e-0000-4000-8000-00000000000f'
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const GESTURE = 'Saving needs a click or key press on a Typose control'

/** `chosen` is the dialog's answer; null cancels it. `takeSlot` takes any call with SLOT from the app's frame. */
function setup(chosen: string | null = 'C:\\Users\\me\\Pictures\\chosen.png') {
  const frame = { url: 'typose://app/index.html', origin: 'typose://app' }
  const contents = { mainFrame: frame, isDestroyed: () => false }
  const win = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents as unknown, senderFrame: frame as typeof frame | null }
  const deps = {
    takeSlot: vi.fn((_frame: unknown, slot: unknown) => slot === SLOT),
    choose: vi.fn(async (_name: string) => chosen ?? undefined),
    write: vi.fn(async (_path: string, _bytes: Uint8Array) => {})
  }
  return { frame, contents, win, event, deps, save: (args: unknown[]) => saveImage(win, event, args, deps) }
}

describe('Save image as… writes a checked PNG only where the user chose, once', () => {
  it('writes exactly the bytes to the chosen path, suggesting a plain name', async () => {
    const { deps, save } = setup()
    expect(await save([PNG, 'Diagram', SLOT])).toEqual({ ok: true })
    expect(deps.choose.mock.calls).toEqual([['Diagram.png']])
    expect(deps.write.mock.calls).toEqual([['C:\\Users\\me\\Pictures\\chosen.png', PNG]])
  })

  it('refuses a call without the save its press opened, before any dialog', async () => {
    const { deps, save } = setup()
    for (const slot of [undefined, 'forged', SLOT.toUpperCase()]) expect(await save([PNG, 'x', slot])).toEqual({ ok: false, reason: GESTURE })
    expect(deps.choose).not.toHaveBeenCalled()
    expect(deps.write).not.toHaveBeenCalled()
  })

  it('refuses another WebContents, a subframe, another page and the wrong arity, without spending the save', async () => {
    const { contents, frame, event, deps, save } = setup()
    event.sender = { ...contents }
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save refused' })
    event.sender = contents
    event.senderFrame = { ...frame }
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save refused' })
    event.senderFrame = null
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save refused' })
    event.senderFrame = frame
    frame.url = 'typose://app/other.html'
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save refused' })
    frame.url = 'typose://app/index.html'
    for (const args of [[], [PNG, 'x'], [PNG, 'x', SLOT, 'extra']]) expect(await save(args)).toEqual({ ok: false, reason: 'Save refused' })
    expect(deps.takeSlot).not.toHaveBeenCalled()
    expect(deps.choose).not.toHaveBeenCalled()
  })

  it('refuses what is not a PNG of at most 16 MiB, once the save is spent', async () => {
    const { deps, save } = setup()
    const over = new Uint8Array(MAX_PNG_BYTES + 1)
    over.set(PNG)
    const exact = new Uint8Array(MAX_PNG_BYTES)
    exact.set(PNG)
    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0])
    for (const [bytes, reason] of [[over, 'Save refused · not an image of at most 16 MiB'], [new Uint8Array(0), 'Save refused · not an image of at most 16 MiB'],
      [Array.from(PNG), 'Save refused · not an image of at most 16 MiB'], [PNG.buffer, 'Save refused · not an image of at most 16 MiB'],
      ['\x89PNG\r\n\x1a\n', 'Save refused · not an image of at most 16 MiB'], [gif, 'Save refused · not a PNG image'], [PNG.slice(0, 7), 'Save refused · not a PNG image'],
      [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00]), 'Save refused · not a PNG image']] as const)
      expect(await save([bytes, 'x', SLOT])).toEqual({ ok: false, reason })
    expect(deps.takeSlot).toHaveBeenCalledTimes(8)
    expect(deps.choose).not.toHaveBeenCalled()
    expect(await save([exact, 'x', SLOT])).toEqual({ ok: true })
    expect(deps.write).toHaveBeenCalledOnce()
  })

  it('writes nothing and says nothing when the dialog is cancelled', async () => {
    const { deps, save } = setup(null)
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: '' })
    expect(deps.choose).toHaveBeenCalledOnce()
    expect(deps.write).not.toHaveBeenCalled()
  })

  it('writes only to a .png name, whatever the user typed in the dialog', async () => {
    for (const chosen of ['C:\\Users\\me\\run.bat', 'C:\\Users\\me\\page.html', 'C:\\Users\\me\\x.png.exe', 'C:\\Users\\me\\noext', 'C:\\Users\\me\\x.png ']) {
      const { deps, save } = setup(chosen)
      expect(await save([PNG, 'x', SLOT]), chosen).toEqual({ ok: false, reason: 'Save refused · the file name must end in .png' })
      expect(deps.write).not.toHaveBeenCalled()
    }
    const { deps, save } = setup('C:\\Users\\me\\Shot.PNG')
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: true })
    expect(deps.write.mock.calls).toEqual([['C:\\Users\\me\\Shot.PNG', PNG]])
  })

  it('reports a write error by its code, never the path in its message, and a dialog that failed', async () => {
    const { deps, save } = setup()
    deps.write.mockRejectedValueOnce(Object.assign(new Error("EACCES: permission denied, open 'C:\\Users\\me\\Pictures\\chosen.png'"), { code: 'EACCES' }))
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save failed · EACCES' })
    deps.write.mockRejectedValueOnce(new Error("no code, at 'C:\\Users\\me\\Pictures\\chosen.png'"))
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save failed · the file could not be written' })
    deps.choose.mockRejectedValueOnce(new Error('no dialog'))
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: false, reason: 'Save failed · no dialog' })
    expect(deps.write).toHaveBeenCalledTimes(2)
  })
})

describe('a press opens one save, for its frame, for a minute', () => {
  function slots() {
    let now = 0
    const g = gestures(() => now)
    const frame = { url: 'typose://app/index.html', origin: 'typose://app' }
    return { g, frame, s: saveSlots(token => g.take(token), () => now), at: (ms: number) => { now = ms } }
  }

  it('takes the save once, from the frame and slot that opened it, however long the drawing took', () => {
    expect(SAVE_SLOT_MS).toBe(60_000)
    const { g, frame, s, at } = slots()
    expect(s.take(frame, SLOT)).toBe(false) // no press, no save
    g.arm(TOKEN)
    s.open(frame, TOKEN, SLOT)
    at(5_000) // past the token's second: the save waits
    expect(s.take(frame, SLOT)).toBe(true)
    expect(s.take(frame, SLOT)).toBe(false) // spent
  })

  it('refuses an expired save, another frame\'s, another slot id, and one opened without a press', () => {
    const { g, frame, s, at } = slots()
    g.arm(TOKEN); s.open(frame, TOKEN, SLOT); at(SAVE_SLOT_MS + 1)
    expect(s.take(frame, SLOT)).toBe(false)
    g.arm(TOKEN); s.open(frame, TOKEN, SLOT)
    expect(s.take({ ...frame }, SLOT)).toBe(false) // a frame object other than the one that pressed (a reload keeps it)
    expect(s.take(frame, SLOT)).toBe(false) // and that try spent it
    g.arm(TOKEN); s.open(frame, TOKEN, SLOT)
    expect(s.take(frame, '2c3d4e5f-0000-4000-8000-000000000010')).toBe(false)
    s.open(frame, TOKEN, SLOT) // the token was spent by the open before: no press, no save
    expect(s.take(frame, SLOT)).toBe(false)
    g.arm(TOKEN); s.open(frame, TOKEN, 'not-a-uuid')
    expect(s.take(frame, 'not-a-uuid')).toBe(false)
  })

  it('a new press replaces the save, and the press that opened one can\'t also drive Show in folder or Open', async () => {
    const { g, frame, s } = slots()
    g.arm(TOKEN); s.open(frame, TOKEN, SLOT)
    g.arm(TOKEN); s.open(frame, TOKEN, '2c3d4e5f-0000-4000-8000-000000000010')
    expect(s.take(frame, SLOT)).toBe(false)
    g.arm(TOKEN); s.open(frame, TOKEN, SLOT)
    const deps = { takeGesture: (t: unknown) => g.take(t), granted: new Set<string>(), resolve: async () => 'C:\\work\\a.pdf', platform: 'win32' as NodeJS.Platform,
      pathext: '', isDirectory: async () => false, isLink: async () => false, longName: async (path: string) => path, show: vi.fn(), open: vi.fn(async () => ''), copy: vi.fn(),
      run: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })), systemRoot: 'C:\\Windows' }
    for (const action of ['show', 'open'] as const)
      expect(await handOff(action, [{ session: 1, doc: 2, gen: 3 }, TOKEN], deps)).toEqual({ ok: false, reason: 'Hand-offs need a click or key press on a Typose control' })
    expect(deps.show).not.toHaveBeenCalled()
    expect(deps.open).not.toHaveBeenCalled()
    expect(deps.run).not.toHaveBeenCalled()
    expect(s.take(frame, SLOT)).toBe(true)
  })

  it('saveImage takes the save with the frame that sent the bytes', async () => {
    const { g, s } = slots()
    const { event, deps, save } = setup()
    deps.takeSlot.mockImplementation((frame, slot) => s.take(frame, slot))
    g.arm(TOKEN); s.open(event.senderFrame, TOKEN, SLOT)
    expect(await save([PNG, 'x', SLOT])).toEqual({ ok: true })
    expect(deps.write).toHaveBeenCalledOnce()
  })
})

describe('the suggested name is a plain base name ending in .png', () => {
  for (const [suggested, name] of [
    ['cover.png', 'cover.png'], ['Cover.PNG', 'Cover.png'], ['Diagram', 'Diagram.png'], ['photo.jpeg', 'photo.jpeg.png'],
    ['..\\..\\Windows\\System32\\evil', 'evil.png'], ['../../etc/passwd', 'passwd.png'], ['C:\\Users\\me\\x.png', 'x.png'], ['\\\\server\\share\\y', 'y.png'],
    ['a/b\\c', 'c.png'], ['..', 'image.png'], ['.', 'image.png'], ['dir/..', 'image.png'], ['', 'image.png'], [null, 'image.png'], [7, 'image.png'],
    ['CON', 'image.png'], ['nul.png', 'image.png'], ['com1.tar', 'image.png'], ['LPT¹', 'image.png'], ['conin$', 'image.png'], ['console', 'console.png'],
    ['name.', 'name.png'], ['name ', 'name.png'], ['name. .', 'name.png'], ['NUL .', 'image.png'], ['  .hidden', 'hidden.png'],
    ['a:b*c?d"e<f>g|h', 'abcdefgh.png'], ['tab\there\u0000', 'tabhere.png'], ['x'.repeat(300), 'x'.repeat(100) + '.png'],
    ['😀'.repeat(150), '😀'.repeat(100) + '.png'],
    // Format characters: a direction override, isolates, a zero-width space and joiner, a BOM, a soft hyphen.
    ['Invoice\u202Efdp.exe', 'Invoicefdp.exe.png'], ['report\u2066.pdf\u2069', 'report.pdf.png'], ['a\u200Bb\u200Dc\uFEFFd\u00ADe', 'abcde.png'], ['\u200Bcon', 'image.png']
  ] as const)
    it(JSON.stringify(suggested).slice(0, 40) + ' → ' + name.slice(0, 20), () => expect(pngName(suggested)).toBe(name))
})
