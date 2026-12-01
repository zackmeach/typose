import { describe, expect, it, vi } from 'vitest'
import { MAX_PNG_BYTES } from '../shared/protocol'
import { pngName, saveImage } from './save-image'

const TOKEN = '0a1b2c3d-0000-4000-8000-00000000000e'
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const GESTURE = 'Saving needs a click or key press on a Typose control'

/** `chosen` is the dialog's answer; null cancels it. */
function setup(chosen: string | null = 'C:\\Users\\me\\Pictures\\chosen.png') {
  const frame = { url: 'typose://app/index.html', origin: 'typose://app' }
  const contents = { mainFrame: frame, isDestroyed: () => false }
  const win = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents as unknown, senderFrame: frame as typeof frame | null }
  const deps = {
    takeGesture: vi.fn((token: unknown) => token === TOKEN),
    choose: vi.fn(async (_name: string) => chosen ?? undefined),
    write: vi.fn(async (_path: string, _bytes: Uint8Array) => {})
  }
  return { frame, contents, win, event, deps, save: (args: unknown[]) => saveImage(win, event, args, deps) }
}

describe('Save image as… writes a checked PNG only where the user chose, once', () => {
  it('writes exactly the bytes to the chosen path, suggesting a plain name', async () => {
    const { deps, save } = setup()
    expect(await save([PNG, 'Diagram', TOKEN])).toEqual({ ok: true })
    expect(deps.choose.mock.calls).toEqual([['Diagram.png']])
    expect(deps.write.mock.calls).toEqual([['C:\\Users\\me\\Pictures\\chosen.png', PNG]])
  })

  it('refuses a call without the armed token, before any dialog', async () => {
    const { deps, save } = setup()
    for (const token of [undefined, 'forged', TOKEN.toUpperCase()]) expect(await save([PNG, 'x', token])).toEqual({ ok: false, reason: GESTURE })
    expect(deps.choose).not.toHaveBeenCalled()
    expect(deps.write).not.toHaveBeenCalled()
  })

  it('refuses another WebContents, a subframe, another page and the wrong arity, without spending the token', async () => {
    const { contents, frame, event, deps, save } = setup()
    event.sender = { ...contents }
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: 'Save refused' })
    event.sender = contents
    event.senderFrame = { ...frame }
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: 'Save refused' })
    event.senderFrame = null
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: 'Save refused' })
    event.senderFrame = frame
    frame.url = 'typose://app/other.html'
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: 'Save refused' })
    frame.url = 'typose://app/index.html'
    for (const args of [[], [PNG, 'x'], [PNG, 'x', TOKEN, 'extra']]) expect(await save(args)).toEqual({ ok: false, reason: 'Save refused' })
    expect(deps.takeGesture).not.toHaveBeenCalled()
    expect(deps.choose).not.toHaveBeenCalled()
  })

  it('refuses what is not a PNG of at most 16 MiB, once the token is spent', async () => {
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
      expect(await save([bytes, 'x', TOKEN])).toEqual({ ok: false, reason })
    expect(deps.takeGesture).toHaveBeenCalledTimes(8)
    expect(deps.choose).not.toHaveBeenCalled()
    expect(await save([exact, 'x', TOKEN])).toEqual({ ok: true })
    expect(deps.write).toHaveBeenCalledOnce()
  })

  it('writes nothing and says nothing when the dialog is cancelled', async () => {
    const { deps, save } = setup(null)
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: '' })
    expect(deps.choose).toHaveBeenCalledOnce()
    expect(deps.write).not.toHaveBeenCalled()
  })

  it('writes only to a .png name, whatever the user typed in the dialog', async () => {
    for (const chosen of ['C:\\Users\\me\\run.bat', 'C:\\Users\\me\\page.html', 'C:\\Users\\me\\x.png.exe', 'C:\\Users\\me\\noext', 'C:\\Users\\me\\x.png ']) {
      const { deps, save } = setup(chosen)
      expect(await save([PNG, 'x', TOKEN]), chosen).toEqual({ ok: false, reason: 'Save refused · the file name must end in .png' })
      expect(deps.write).not.toHaveBeenCalled()
    }
    const { deps, save } = setup('C:\\Users\\me\\Shot.PNG')
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: true })
    expect(deps.write.mock.calls).toEqual([['C:\\Users\\me\\Shot.PNG', PNG]])
  })

  it('reports a write error, and a dialog that failed', async () => {
    const { deps, save } = setup()
    deps.write.mockRejectedValueOnce(new Error("EACCES: permission denied, open 'C:\\Users\\me\\Pictures\\chosen.png'"))
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: "Save failed · EACCES: permission denied, open 'C:\\Users\\me\\Pictures\\chosen.png'" })
    deps.choose.mockRejectedValueOnce(new Error('no dialog'))
    expect(await save([PNG, 'x', TOKEN])).toEqual({ ok: false, reason: 'Save failed · no dialog' })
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
    ['😀'.repeat(150), '😀'.repeat(100) + '.png']
  ] as const)
    it(JSON.stringify(suggested).slice(0, 40) + ' → ' + name.slice(0, 20), () => expect(pngName(suggested)).toBe(name))
})
