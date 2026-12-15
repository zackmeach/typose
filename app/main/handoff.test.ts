import { describe, expect, it, vi } from 'vitest'
import { type HandoffDeps, gestures, handOff, pathRefusal } from './handoff'

const FILE = 'C:\\work\\notes.txt'
const TOKEN = '0a1b2c3d-0000-4000-8000-00000000000e'
const GESTURE = 'Hand-offs need a click or key press on a Typose control'
const PROGRAM = 'Typose won’t open programs or scripts · show the file in its folder instead'
const MEDIA_ONLY = 'Typose only hands off documents and media. You can show the file in its folder instead.'
const NEEDS_WARNING = 'HTML, SVG and XML files can run scripts · Typose hands them off only after a warning'
const WARNED_ONLY = 'Only HTML, SVG and XML files are handed off from the warning'
/** No shell, and on Windows the command line exactly as written. */
const RUN = { shell: false, windowsVerbatimArguments: true }
/** Windows' Open with… for `path`: the system's rundll32, started in System32, with the path whole after OpenAs_RunDLL. */
const openAs = (path: string, system32 = 'C:\\Windows\\System32') =>
  [system32 + '\\rundll32.exe', ['shell32.dll,OpenAs_RunDLL ' + path], { ...RUN, cwd: system32 }]
const CHOOSER = ['/usr/bin/osascript', ['-e', 'POSIX path of (choose application as alias)'], RUN]
const CHOSEN = '/Applications/Preview.app/'

function deps(over: Partial<Pick<HandoffDeps, 'resolve' | 'isDirectory' | 'isLink' | 'longName' | 'platform' | 'systemRoot'>> & { open?: HandoffDeps['open']; run?: HandoffDeps['run'] } = {}) {
  return {
    takeGesture: vi.fn((token: unknown) => token === TOKEN),
    granted: new Set([FILE]),
    resolve: vi.fn(over.resolve ?? (async (_subject: unknown) => FILE)),
    platform: over.platform ?? 'win32' as NodeJS.Platform,
    pathext: '.COM;.EXE;.BAT;.CMD;.FOO',
    isDirectory: vi.fn(over.isDirectory ?? (async (_path: string) => false)),
    isLink: vi.fn(over.isLink ?? (async (_path: string) => false)),
    longName: vi.fn(over.longName ?? (async (path: string) => path)),
    show: vi.fn((_path: string) => {}),
    open: vi.fn(over.open ?? (async (_path: string) => '')),
    copy: vi.fn((_path: string) => {}),
    // As macOS's chooser answers when Preview is chosen; Windows' Open with… ignores the answer.
    run: vi.fn(over.run ?? (async (_program: string, _args: readonly string[], _options: typeof RUN) => ({ code: 0, stdout: CHOSEN + '\n', stderr: '' }))),
    systemRoot: 'systemRoot' in over ? over.systemRoot : 'C:\\Windows'
  }
}
const DOC = { session: 1, doc: 2, gen: 3 }
/** What stat and realpath throw for a path that isn't there. */
const ENOENT = async (): Promise<never> => { throw Object.assign(new Error('ENOENT: no such file or directory, stat \'C:\\work\\notes.txt\''), { code: 'ENOENT' }) }
/** A hand-off as the preload sends it after a trusted press: the subject and the armed token. */
const ask = (action: 'show' | 'open' | 'copy' | 'warned', subject: unknown, d: HandoffDeps) => handOff(action, [subject, TOKEN], d)

describe('Z79: a hand-off needs a fresh user gesture', () => {
  it('refuses a call without the armed token, before asking anyone for a path', async () => {
    const d = deps()
    for (const args of [[{ path: FILE }], [{ path: FILE }, undefined], [{ path: FILE }, 'forged'], [{ path: FILE }, TOKEN, 'extra']])
      expect(await handOff('show', args, d), JSON.stringify(args)).toEqual({ ok: false, reason: GESTURE })
    expect(d.show).not.toHaveBeenCalled()
    expect(d.resolve).not.toHaveBeenCalled()
    expect(await ask('show', { path: FILE }, d)).toEqual({ ok: true })
  })

  it('arms one token at a time, once, for a second', () => {
    let now = 0
    const g = gestures(() => now)
    g.arm(TOKEN)
    expect(g.take('00000000-0000-4000-8000-000000000002')).toBe(false) // a wrong token also spends the armed one
    expect(g.take(TOKEN)).toBe(false)
    g.arm(TOKEN)
    now = 1000
    expect(g.take(TOKEN)).toBe(true)
    expect(g.take(TOKEN)).toBe(false)
    g.arm(TOKEN)
    now = 2001
    expect(g.take(TOKEN)).toBe(false)
    for (const bad of [undefined, 7, 'not-a-uuid', TOKEN.toUpperCase()]) {
      g.arm(bad)
      expect(g.take(bad)).toBe(false)
    }
  })
})

describe('Z79: only a plain local path reaches the OS', () => {
  for (const path of ['\\\\server\\share\\notes.txt', '//server/share/notes.txt', '\\\\?\\C:\\work\\notes.txt', '\\\\?\\UNC\\server\\share\\x.txt',
    '\\\\.\\pipe\\x', '\\??\\C:\\x.txt', 'notes.txt', 'C:notes.txt', 'C:\\work\\notes.txt:evil.bat', 'C:\\work\\a\u0007.txt', '', 'C:\\' + 'a'.repeat(32_767),
    // Shapes Windows rewrites when it opens them: the name it acts on isn't the name checked.
    'C:\\kit\\setup.bat\\.', 'C:\\kit\\setup.bat\\..', 'C:\\kit\\setup.bat.', 'C:\\kit\\setup.bat ', 'C:\\kit\\setup.bat. .', 'C:\\kit.\\notes.txt',
    'C:\\kit \\notes.txt', 'C:\\kit\\.\\notes.txt', 'C:\\kit\\..\\notes.txt', 'C:\\kit\\\\notes.txt', 'C:\\kit\\', 'C:\\kit\\ ', 'C:/kit/notes.txt'])
    it('refuses ' + JSON.stringify(path.slice(0, 40)), () => expect(pathRefusal(path, 'win32')).not.toBeNull())
  it('accepts normalized drive paths on Windows and absolute paths elsewhere', () => {
    expect(pathRefusal(FILE, 'win32')).toBeNull()
    expect(pathRefusal('c:\\Work\\NOTES.txt', 'win32')).toBeNull()
    expect(pathRefusal('C:\\.config\\notes.txt', 'win32')).toBeNull()
    expect(pathRefusal('/home/me/notes.txt', 'linux')).toBeNull()
    expect(pathRefusal('/home/me/./notes.txt', 'linux')).not.toBeNull()
    expect(pathRefusal('//server/share/notes.txt', 'darwin')).not.toBeNull()
  })
})

describe('Z79: the page names only what Typose holds', () => {
  for (const subject of [null, FILE, [FILE], 7])
    it('refuses subject shape ' + JSON.stringify(subject), async () => {
      const d = deps()
      expect(await ask('show', subject, d)).toMatchObject({ ok: false })
      expect(d.show).not.toHaveBeenCalled()
      expect(d.resolve).not.toHaveBeenCalled()
    })

  it('takes a path only if main handed it to the page', async () => {
    const d = deps()
    expect(await ask('show', { path: 'C:\\Windows\\notepad.exe' }, d)).toEqual({ ok: false, reason: 'Not a file Typose holds' })
    expect(await ask('show', { path: FILE }, d)).toEqual({ ok: true })
    expect(d.show.mock.calls).toEqual([[FILE]])
  })

  it('asks the core host for everything else, with only the fields it reads', async () => {
    const d = deps()
    expect(await ask('open', { ...DOC, target: 'x.bat', extra: { big: true } }, d)).toEqual({ ok: true })
    expect(d.resolve.mock.calls).toEqual([[{ ...DOC, href: undefined }]])
    const entry = { session: 1, root: '1', node: '4' }
    await ask('show', { entry, doc: 9 }, d)
    expect(d.resolve).toHaveBeenLastCalledWith({ entry })
    await ask('show', { ...DOC, href: 'setup.bat' }, d)
    expect(d.resolve).toHaveBeenLastCalledWith({ ...DOC, href: 'setup.bat' })
    expect(d.run.mock.calls).toEqual([openAs(FILE)])
  })

  it('refuses what the core host refuses, and a network path it holds', async () => {
    const refused = deps({ resolve: vi.fn(async () => { throw new Error('no document 9') }) })
    expect(await ask('show', { ...DOC, doc: 9 }, refused)).toEqual({ ok: false, reason: 'Not a file Typose holds · no document 9' })
    const unc = deps({ resolve: vi.fn(async () => '\\\\server\\share\\notes.txt') })
    expect(await ask('show', DOC, unc)).toMatchObject({ ok: false, reason: 'Typose doesn’t hand off network or device paths' })
    const dotted = deps({ resolve: vi.fn(async () => 'C:\\kit\\setup.bat\\.') })
    expect(await ask('open', DOC, dotted)).toMatchObject({ ok: false })
    expect(refused.show).not.toHaveBeenCalled()
    expect(unc.show).not.toHaveBeenCalled()
    expect(dotted.run).not.toHaveBeenCalled()
  })
})

describe('A link or sidebar entry: no part of its path may be a symbolic link or junction', () => {
  const LINKED = 'Typose doesn’t hand off a file reached through a symbolic link or junction'
  const ENTRY = { entry: { session: 1, root: '1', node: '4' } }
  const LINK = { ...DOC, href: 'shared/notes.txt' }

  it('looks at each part with lstat, from the top down, and refuses at the first link before anything follows it', async () => {
    for (const action of ['show', 'open', 'warned'] as const)
      for (const subject of [ENTRY, LINK]) {
        const path = action === 'warned' ? 'C:\\work\\shared\\page.html' : 'C:\\work\\shared\\notes.txt'
        const d = deps({ resolve: vi.fn(async () => path), isLink: vi.fn(async (part: string) => part === 'C:\\work\\shared') })
        expect(await ask(action, subject, d), action).toEqual({ ok: false, reason: LINKED })
        expect(d.isLink.mock.calls, action).toEqual([['C:\\work'], ['C:\\work\\shared']])
        expect([...d.show.mock.calls, ...d.longName.mock.calls, ...d.isDirectory.mock.calls, ...d.run.mock.calls], action).toEqual([])
      }
    const last = deps({ platform: 'darwin', resolve: vi.fn(async () => '/Users/me/notes.txt'), isLink: vi.fn(async (part: string) => part === '/Users/me/notes.txt') })
    expect(await ask('show', ENTRY, last)).toEqual({ ok: false, reason: LINKED })
    expect(last.isLink.mock.calls).toEqual([['/Users'], ['/Users/me'], ['/Users/me/notes.txt']])
    expect(last.show).not.toHaveBeenCalled()
  })

  it('hands off a link or entry with no link on its path, having looked at every part', async () => {
    const d = deps({ resolve: vi.fn(async () => 'C:\\work\\shared\\notes.txt') })
    expect(await ask('open', LINK, d)).toEqual({ ok: true })
    expect(d.isLink.mock.calls).toEqual([['C:\\work'], ['C:\\work\\shared'], ['C:\\work\\shared\\notes.txt']])
    expect(d.run.mock.calls).toEqual([openAs('C:\\work\\shared\\notes.txt')])
  })

  it('leaves a file opened by hand, a held document and an image’s Copy path as they were', async () => {
    const d = deps({ isLink: vi.fn(async () => true) })
    expect(await ask('open', { path: FILE }, d)).toEqual({ ok: true })
    expect(await ask('show', DOC, d)).toEqual({ ok: true })
    expect(await ask('copy', { ...DOC, src: 'a.png', href: 'b.txt' }, d)).toEqual({ ok: true })
    expect(d.isLink).not.toHaveBeenCalled()
  })

  it('says why in plain words when lstat can’t look', async () => {
    const missing = deps({ isLink: vi.fn(ENOENT) })
    expect(await ask('show', ENTRY, missing)).toEqual({ ok: false, reason: `File not found at ${FILE}` })
    const denied = deps({ isLink: vi.fn(async () => { throw Object.assign(new Error('EPERM: operation not permitted, lstat \'C:\\work\''), { code: 'EPERM' }) }) })
    expect(await ask('open', LINK, denied)).toEqual({ ok: false, reason: 'Typose couldn’t look at this file on disk (EPERM)' })
    expect([...missing.show.mock.calls, ...denied.run.mock.calls]).toEqual([])
  })
})

describe('Copy path on a Rendered image: the path the core resolves for the image it shows, checked like any hand-off', () => {
  it('asks the core host for the image source only, and writes its checked path once', async () => {
    const d = deps({ resolve: vi.fn(async () => 'C:\\pics\\cover.png') })
    expect(await ask('copy', { ...DOC, src: 'cover.png', href: 'setup.bat', entry: undefined }, d)).toEqual({ ok: true })
    expect(d.resolve.mock.calls).toEqual([[{ ...DOC, src: 'cover.png' }]])
    expect(d.copy.mock.calls).toEqual([['C:\\pics\\cover.png']])
    expect(d.show).not.toHaveBeenCalled()
    expect(d.open).not.toHaveBeenCalled()
    // Show and Open never send an image's source to the core host.
    await ask('show', { ...DOC, src: 'cover.png' }, d)
    expect(d.resolve).toHaveBeenLastCalledWith({ ...DOC, href: undefined })
  })

  it('needs the gesture, and puts nothing on the clipboard that pathRefusal refuses or the core host refuses', async () => {
    const d = deps()
    expect(await handOff('copy', [{ ...DOC, src: 'cover.png' }, 'forged'], d)).toEqual({ ok: false, reason: GESTURE })
    for (const path of ['\\\\server\\share\\cover.png', 'C:\\pics\\cover.png:stream', 'C:\\pics\\cover.png.'])
      expect(await ask('copy', { ...DOC, src: 'cover.png' }, deps({ resolve: vi.fn(async () => path) })), path).toMatchObject({ ok: false })
    const refused = deps({ resolve: vi.fn(async () => { throw new Error('the document doesn\'t link to this target') }) })
    expect(await ask('copy', { ...DOC, src: 'other.png' }, refused)).toEqual({ ok: false, reason: 'Not a file Typose holds · the document doesn\'t link to this target' })
    expect(d.copy).not.toHaveBeenCalled()
    expect(refused.copy).not.toHaveBeenCalled()
    // A program's path is only text on the clipboard: Copy path takes it, as the card's Copy path does.
    const program = deps({ resolve: vi.fn(async () => 'C:\\kit\\setup.bat') })
    expect(await ask('copy', { ...DOC, src: 'setup.bat' }, program)).toEqual({ ok: true })
    expect(program.copy.mock.calls).toEqual([['C:\\kit\\setup.bat']])
  })
})

describe('Z79: Open with… hands off only documents and media', () => {
  for (const path of ['C:\\kit\\setup.bat', 'C:\\kit\\SETUP.BAT', 'C:\\kit\\run.ps1', 'C:\\kit\\Tool.lnk', 'C:\\kit\\a.exe', 'C:\\kit\\x.settingcontent-ms',
    'C:\\kit\\help.chm', 'C:\\kit\\.bat', 'C:\\kit\\custom.foo'])
    it('refuses the program or script ' + path, async () => {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d)).toEqual({ ok: false, reason: PROGRAM })
      expect(d.run).not.toHaveBeenCalled()
      expect(await ask('show', DOC, d)).toEqual({ ok: true }) // Show in Explorer is allowed for any checked path
      expect(d.show.mock.calls).toEqual([[path]])
    })

  for (const path of ['C:\\kit\\rv-never.jnlp', 'C:\\kit\\x.rdp', 'C:\\kit\\x.wsb', 'C:\\kit\\x.themepack', 'C:\\kit\\page.htm', 'C:\\kit\\x.svgz',
    'C:\\kit\\x.docm', 'C:\\kit\\README', 'C:\\kit\\.gitignore'])
    it('refuses anything not on the allowlist: ' + path, async () => {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d)).toEqual({ ok: false, reason: MEDIA_ONLY })
      expect(d.run).not.toHaveBeenCalled()
      expect(await ask('show', DOC, d)).toEqual({ ok: true })
    })

  it('opens allowlisted documents and media, whatever the extension’s case', async () => {
    for (const path of ['C:\\kit\\a.pdf', 'C:\\kit\\b.PNG', 'C:\\kit\\c.Jpeg', 'C:\\kit\\d.docx', 'C:\\kit\\e.zip', 'C:\\kit\\f.md', 'C:\\kit\\g.tar.gz', 'C:\\kit\\h.jsonc', 'C:\\kit\\i.NDJSON']) {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d), path).toEqual({ ok: true })
      expect(d.run.mock.calls).toEqual([openAs(path)])
    }
  })

  it('refuses a folder, and reports what the OS refused', async () => {
    const folder = deps({ isDirectory: vi.fn(async () => true) })
    expect(await ask('open', DOC, folder)).toEqual({ ok: false, reason: 'Open with… opens files, not folders' })
    expect(folder.run).not.toHaveBeenCalled()
    const failing = deps({ platform: 'linux', resolve: vi.fn(async () => '/home/me/notes.txt'), open: vi.fn(async () => 'No application is associated') })
    expect(await ask('open', DOC, failing)).toEqual({ ok: false, reason: 'No application is associated' })
    // A file that isn't there is said in the card's words for a missing file, whichever look at the disk finds it gone.
    for (const [path, over] of [[FILE, { isDirectory: vi.fn(ENOENT) }], [FILE, { longName: vi.fn(ENOENT) }],
      ['/home/me/notes.txt', { platform: 'linux', isDirectory: vi.fn(ENOENT) }]] as const) {
      const missing = deps({ resolve: vi.fn(async () => path), ...over })
      expect(await ask('open', DOC, missing)).toEqual({ ok: false, reason: `File not found at ${path}` })
      expect([...missing.run.mock.calls, ...missing.open.mock.calls]).toEqual([])
    }
  })
})

describe('Open with…: every check comes first, in the same order, on every system', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const)
    it('on ' + platform, async () => {
      const at = (name: string) => (platform === 'win32' ? 'C:\\kit\\' : '/kit/') + name
      const folder = async () => true
      // Each subject fails its check and every one after it, so the words name the first: a network path to a program,
      // a folder named like a program, one of a warned type, one not on the allowlist, one on it. No case reaches the
      // system, and no path is looked at on disk before the checks on its name.
      const cases: [string, Parameters<typeof deps>[0], unknown[], string][] = [
        ['the gesture', {}, [{ path: at('setup.bat') }, 'forged'], GESTURE],
        ['a held subject', {}, [{ path: at('setup.bat') }, TOKEN], 'Not a file Typose holds'],
        ['the core host', { resolve: async () => { throw new Error('no document 9') } }, [DOC, TOKEN], 'Not a file Typose holds · no document 9'],
        ['a plain local path', { resolve: async () => (platform === 'win32' ? '\\\\server\\share\\' : '//server/share/') + 'setup.bat', isDirectory: folder },
          [DOC, TOKEN], 'Typose doesn’t hand off network or device paths'],
        ['programs and scripts', { resolve: async () => at('setup.bat'), isDirectory: folder }, [DOC, TOKEN], PROGRAM],
        ['the warning', { resolve: async () => at('page.html'), isDirectory: folder }, [DOC, TOKEN], NEEDS_WARNING],
        ['the allowlist', { resolve: async () => at('page.htm'), isDirectory: folder }, [DOC, TOKEN], MEDIA_ONLY]
      ]
      for (const [check, over, args, reason] of cases) {
        const d = deps({ platform, ...over })
        expect(await handOff('open', args, d), check).toEqual({ ok: false, reason })
        expect(d.isDirectory, check).not.toHaveBeenCalled()
        expect(d.longName, check).not.toHaveBeenCalled()
        expect([...d.run.mock.calls, ...d.open.mock.calls], check).toEqual([])
      }
      const label = platform === 'linux' ? 'Open with default app' : 'Open with…'
      const directory = deps({ platform, resolve: async () => at('photos.zip'), isDirectory: folder })
      expect(await ask('open', DOC, directory)).toEqual({ ok: false, reason: `${label} opens files, not folders` })
      expect([...directory.run.mock.calls, ...directory.open.mock.calls]).toEqual([])
      const file = deps({ platform, resolve: async () => at('photos.zip') })
      expect(await ask('open', DOC, file)).toEqual({ ok: true })
      expect(file.isDirectory.mock.calls).toEqual([[at('photos.zip')]])
      expect(file.longName.mock.calls).toEqual(platform === 'win32' ? [[at('photos.zip')]] : []) // only Windows has short names
      expect(platform === 'linux' ? file.open.mock.calls : file.run.mock.calls).toEqual(platform === 'win32' ? [openAs(at('photos.zip'))]
        : platform === 'darwin' ? [CHOOSER, ['/usr/bin/open', ['-a', CHOSEN, at('photos.zip')], RUN]] : [[at('photos.zip')]])
    })
})

describe('HTML, SVG and XML: Open with… only from the warning sheet, through its own action', () => {
  const WARNED = ['C:\\kit\\page.html', 'C:\\kit\\PAGE.HTML', 'C:\\kit\\icon.svg', 'C:\\kit\\Icon.Svg', 'C:\\kit\\feed.xml', 'C:\\kit\\FEED.XML']

  it('plain Open with… refuses each, with words that say it needs the warning first', async () => {
    for (const path of WARNED) {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d), path).toEqual({ ok: false, reason: NEEDS_WARNING })
      expect(d.run).not.toHaveBeenCalled()
    }
    // macOS keeps a name's trailing dot or space, and the name is still judged by its type.
    for (const path of ['/kit/page.html.', '/kit/page.html '])
      expect(await ask('open', DOC, deps({ platform: 'darwin', resolve: vi.fn(async () => path) })), path).toEqual({ ok: false, reason: NEEDS_WARNING })
  })

  it('the warning’s action opens each, through the same Open with…, on every system', async () => {
    for (const path of WARNED) {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('warned', DOC, d), path).toEqual({ ok: true })
      expect(d.run.mock.calls).toEqual([openAs(path)])
      expect(d.isDirectory.mock.calls).toEqual([[path]])
    }
    const mac = deps({ platform: 'darwin', resolve: vi.fn(async () => '/kit/page.html. ') })
    expect(await ask('warned', DOC, mac)).toEqual({ ok: true })
    expect(mac.run.mock.calls).toEqual([CHOOSER, ['/usr/bin/open', ['-a', CHOSEN, '/kit/page.html. '], RUN]])
    const linux = deps({ platform: 'linux', resolve: vi.fn(async () => '/kit/icon.svg') })
    expect(await ask('warned', DOC, linux)).toEqual({ ok: true })
    expect(linux.open.mock.calls).toEqual([['/kit/icon.svg']])
  })

  it('the warning’s action refuses everything else, and runs every check Open with… runs', async () => {
    for (const [path, reason] of [['C:\\kit\\a.pdf', WARNED_ONLY], ['C:\\kit\\run.js', PROGRAM], ['C:\\kit\\custom.foo', PROGRAM],
      ['C:\\kit\\x.xyz', WARNED_ONLY], ['C:\\kit\\page.htm', WARNED_ONLY], ['C:\\kit\\README', WARNED_ONLY],
      ['C:\\kit\\page.html.', 'Typose hands off only plain file paths'], ['\\\\server\\share\\page.html', 'Typose doesn’t hand off network or device paths']]) {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('warned', DOC, d), path).toEqual({ ok: false, reason })
      expect(d.isDirectory).not.toHaveBeenCalled()
      expect(d.run).not.toHaveBeenCalled()
    }
    const folder = deps({ resolve: vi.fn(async () => 'C:\\kit\\x.html'), isDirectory: vi.fn(async () => true) })
    expect(await ask('warned', DOC, folder)).toEqual({ ok: false, reason: 'Open with… opens files, not folders' })
    const missing = deps({ resolve: vi.fn(async () => 'C:\\kit\\gone.html'), longName: vi.fn(ENOENT) })
    expect(await ask('warned', DOC, missing)).toEqual({ ok: false, reason: 'File not found at C:\\kit\\gone.html' })
    // Any other failure to read the long name is said in plain words, with the OS's code.
    const denied = deps({ resolve: vi.fn(async () => 'C:\\kit\\x.html'), longName: vi.fn(async () => { throw Object.assign(new Error('EPERM: operation not permitted, realpath'), { code: 'EPERM' }) }) })
    expect(await ask('warned', DOC, denied)).toEqual({ ok: false, reason: 'Typose couldn’t look at this file on disk (EPERM)' })
    expect(denied.run).not.toHaveBeenCalled()
    const held = deps()
    expect(await ask('warned', { path: 'C:\\kit\\page.html' }, held)).toEqual({ ok: false, reason: 'Not a file Typose holds' })
    for (const d of [folder, missing, held]) expect(d.run).not.toHaveBeenCalled()
  })

  it('needs the gesture', async () => {
    const d = deps({ resolve: vi.fn(async () => 'C:\\kit\\page.html') })
    for (const token of [undefined, 'forged'])
      expect(await handOff('warned', [DOC, token], d)).toEqual({ ok: false, reason: GESTURE })
    expect(d.resolve).not.toHaveBeenCalled()
    expect(d.run).not.toHaveBeenCalled()
  })

  it('on Windows, judges a short (8.3) name by its long name too, both ways, and hands off the name as written', async () => {
    const short = (written: string, real: string) => deps({ resolve: vi.fn(async () => written), longName: vi.fn(async () => real) })
    // Open with… on a short name for a type the allowlist has, whose real type it doesn't.
    const docm = short('C:\\kit\\REPORT~1.DOC', 'C:\\kit\\report.docm')
    expect(await ask('open', DOC, docm)).toEqual({ ok: false, reason: MEDIA_ONLY })
    expect(docm.longName.mock.calls).toEqual([['C:\\kit\\REPORT~1.DOC']])
    // The warning's action on a short name for a warned type, whose real type is longer.
    expect(await ask('warned', DOC, short('C:\\kit\\PAGE~1.SVG', 'C:\\kit\\page.svgz'))).toEqual({ ok: false, reason: WARNED_ONLY })
    // Where both names agree, the name as written is the one handed off.
    const pdf = short('C:\\kit\\REPORT~1.PDF', 'C:\\kit\\report.pdf')
    expect(await ask('open', DOC, pdf)).toEqual({ ok: true })
    expect(pdf.run.mock.calls).toEqual([openAs('C:\\kit\\REPORT~1.PDF')])
    const svg = short('C:\\kit\\PAGE~1.SVG', 'C:\\kit\\page.svg')
    expect(await ask('warned', DOC, svg)).toEqual({ ok: true })
    expect(svg.run.mock.calls).toEqual([openAs('C:\\kit\\PAGE~1.SVG')])
  })
})

describe('Open with… on Windows: the system’s own Open-with dialog', () => {
  const long = (length: number) => 'C:\\kit\\' + 'a'.repeat(length - 'C:\\kit\\.pdf'.length) + '.pdf'
  // rundll32 hands OpenAs_RunDLL the rest of its command line as written: the path goes whole.
  for (const path of ['C:\\Users\\Ann Lee\\My Notes\\q3  plan.pdf', 'C:\\kit\\notes & more.pdf', 'C:\\kit\\a&calc.pdf', 'C:\\kit\\100% %PATH% %%.pdf',
    'C:\\kit\\a^b ^& c.pdf', 'C:\\kit\\-x.pdf', 'C:\\-\\--help.pdf', 'C:\\kit\\a,b.pdf', 'C:\\kit\\résumé 日本.pdf', long(259)])
    it('passes ' + JSON.stringify(path.slice(0, 48)) + ' so that it can only name the file', async () => {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d)).toEqual({ ok: true })
      expect(d.run.mock.calls).toEqual([openAs(path)])
    })

  // A leading `/` or `-` can't start it (the path starts with its drive), nor can a name end in a dot or space, which
  // Windows would drop; and a path longer than MAX_PATH is refused with its own words.
  for (const [path, reason] of [['/kit/x.pdf', 'Typose hands off only local paths'], ['-x.pdf', 'Typose hands off only local paths'],
    ['C:\\kit/x.pdf', 'Typose hands off only plain file paths'], ['C:\\kit\\x.pdf.', 'Typose hands off only plain file paths'],
    ['C:\\kit\\x.pdf ', 'Typose hands off only plain file paths'], ['C:\\kit \\x.pdf', 'Typose hands off only plain file paths'],
    ['C:\\kit.\\x.pdf', 'Typose hands off only plain file paths'], ['C:\\kit\\x\t.pdf', 'Typose can’t hand off this path'],
    ['C:\\kit\\x\n.pdf', 'Typose can’t hand off this path'], [long(260), 'Open with… takes paths of up to 259 characters · show the file in its folder instead']])
    it('refuses ' + JSON.stringify(path.slice(0, 48)) + ' before any call', async () => {
      const d = deps({ resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d)).toEqual({ ok: false, reason })
      expect(d.run).not.toHaveBeenCalled()
    })

  it('says so when rundll32 can’t start, and takes no exit code as a failure', async () => {
    const missing = deps({ run: vi.fn(async () => { throw new Error('spawn C:\\Windows\\System32\\rundll32.exe ENOENT') }) })
    expect(await ask('open', DOC, missing)).toEqual({ ok: false, reason: 'Open with… didn’t start · spawn C:\\Windows\\System32\\rundll32.exe ENOENT' })
    const exited = deps({ run: vi.fn(async () => ({ code: 1, stdout: '', stderr: '' })) })
    expect(await ask('open', DOC, exited)).toEqual({ ok: true })
  })

  it('takes rundll32 from %SystemRoot%\\System32, C:\\Windows when it is unset or empty, and starts it there', async () => {
    for (const [systemRoot, system32] of [[undefined, 'C:\\Windows\\System32'], ['', 'C:\\Windows\\System32'], ['D:\\WinNT', 'D:\\WinNT\\System32'],
      ['d:/winnt/', 'd:\\winnt\\System32']] as const) {
      const d = deps({ systemRoot })
      expect(await ask('open', DOC, d), String(systemRoot)).toEqual({ ok: true })
      expect(d.run.mock.calls).toEqual([openAs(FILE, system32)])
    }
  })

  it('starts nothing when %SystemRoot% isn’t an absolute path', async () => {
    for (const systemRoot of ['Windows', '.\\Windows', '\\Windows', 'C:Windows', '\\\\server\\share\\Windows', ' ']) {
      const d = deps({ systemRoot })
      expect(await ask('open', DOC, d), systemRoot).toEqual({ ok: false, reason: 'Open with… didn’t start · %SystemRoot% isn’t an absolute path' })
      expect(d.run).not.toHaveBeenCalled()
    }
  })
})

describe('Open with… on macOS: the application chooser, then open -a', () => {
  // Each starts with `/`, so neither osascript nor open reads it as an option; it is never in the chooser's script.
  for (const path of ['/Users/me/My Notes/q3 & plan.pdf', '/Users/me/-rf.pdf', '/Users/me/--args.pdf', '/Users/me/$(touch x) `y`.pdf', '/Users/me/a\'b"c.pdf',
    '/Users/me/100% ^ ; | x.pdf', '/Users/me/notes.pdf ', '/Users/me/notes.pdf.'])
    it('opens ' + JSON.stringify(path) + ' in the app chosen, as one argument', async () => {
      const d = deps({ platform: 'darwin', resolve: vi.fn(async () => path) })
      expect(await ask('open', DOC, d)).toEqual({ ok: true })
      expect(d.run.mock.calls).toEqual([CHOOSER, ['/usr/bin/open', ['-a', CHOSEN, path], RUN]])
    })

  it('does nothing, and says nothing, when the chooser is cancelled', async () => {
    const d = deps({ platform: 'darwin', resolve: vi.fn(async () => '/Users/me/notes.pdf'),
      run: vi.fn(async () => ({ code: 1, stdout: '', stderr: '0:47: execution error: User canceled. (-128)\n' })) })
    expect(await ask('open', DOC, d)).toEqual({ ok: true })
    expect(d.run.mock.calls).toEqual([CHOOSER])
  })

  it('says so when the chooser or open fails, or can’t start', async () => {
    const at = vi.fn(async () => '/Users/me/notes.pdf')
    const chooser = deps({ platform: 'darwin', resolve: at, run: vi.fn(async () => ({ code: 1, stdout: '', stderr: 'execution error: Not authorized. (-1743)\n' })) })
    expect(await ask('open', DOC, chooser)).toEqual({ ok: false, reason: 'Open with… didn’t start · execution error: Not authorized. (-1743)' })
    const nothing = deps({ platform: 'darwin', resolve: at, run: vi.fn(async () => ({ code: 0, stdout: '\n', stderr: '' })) })
    expect(await ask('open', DOC, nothing)).toEqual({ ok: false, reason: 'Open with… didn’t start · the chooser named no app' })
    expect(nothing.run).toHaveBeenCalledTimes(1)
    const open = deps({ platform: 'darwin', resolve: at, run: vi.fn(async (program: string) =>
      program === '/usr/bin/open' ? { code: 1, stdout: '', stderr: 'The application cannot be opened.\n' } : { code: 0, stdout: CHOSEN + '\n', stderr: '' }) })
    expect(await ask('open', DOC, open)).toEqual({ ok: false, reason: 'Open with… didn’t start · The application cannot be opened.' })
    const missing = deps({ platform: 'darwin', resolve: at, run: vi.fn(async () => { throw new Error('spawn /usr/bin/osascript ENOENT') }) })
    expect(await ask('open', DOC, missing)).toEqual({ ok: false, reason: 'Open with… didn’t start · spawn /usr/bin/osascript ENOENT' })
  })
})

describe('Open with default app on Linux: shell.openPath, unchanged', () => {
  it('opens the default app, and starts no program', async () => {
    const d = deps({ platform: 'linux', resolve: vi.fn(async () => '/home/me/notes & more.pdf') })
    expect(await ask('open', DOC, d)).toEqual({ ok: true })
    expect(d.open.mock.calls).toEqual([['/home/me/notes & more.pdf']])
    expect(d.run).not.toHaveBeenCalled()
  })

  it('refuses the types whose app Linux picks by their contents, which Windows and macOS hand to their chooser', async () => {
    for (const name of ['a.jsonc', 'b.JSONL', 'c.ndjson']) {
      const linux = deps({ platform: 'linux', resolve: vi.fn(async () => '/home/me/' + name) })
      expect(await ask('open', DOC, linux), name).toEqual({ ok: false,
        reason: 'Typose doesn’t hand off JSONC, JSONL or NDJSON files on Linux, where their app is picked by their contents · show the file in its folder instead' })
      expect(linux.open).not.toHaveBeenCalled()
      expect(await ask('show', DOC, linux), name).toEqual({ ok: true })
      for (const platform of ['win32', 'darwin'] as const)
        expect(await ask('open', DOC, deps({ platform, resolve: vi.fn(async () => (platform === 'win32' ? 'C:\\me\\' : '/Users/me/') + name) })), platform + name).toEqual({ ok: true })
    }
    expect(await ask('open', DOC, deps({ platform: 'linux', resolve: vi.fn(async () => '/home/me/a.json') }))).toEqual({ ok: true })
  })
})
