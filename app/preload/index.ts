import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Command, DroppedPaths, MainMessage, TyposeApi } from '../shared/protocol'

/** True only in the test-hooks build (`npm run build:hooks`); the shipped bundle has no hook code (plan §5). */
declare const __TEST_HOOKS__: boolean

// Brief §6.5: scale the whole view from 50–200%, before a lens can consume Ctrl+wheel as scrolling. Main steps the
// browser's factor: webFrame's own copy is reset by the browser's echo of an earlier step, and a step taken from it
// was lost.
window.addEventListener('wheel', (event) => {
  if (!event.ctrlKey || event.deltaY === 0) return
  event.preventDefault()
  ipcRenderer.send('zoom', event.deltaY < 0 ? 'in' : 'out')
}, { capture: true, passive: false })

// The sandboxed page can't receive a MessagePort over contextBridge, so main's messages are forwarded with
// window.postMessage, to this page's own origin only (the spike posted with '*'). The page accepts them only
// from `event.source === window` (plan C7).
const forward = (message: MainMessage, ports?: MessagePort[]) => window.postMessage(message, window.location.origin, ports)
ipcRenderer.on('core-port', (event, { session }: { session: number }) => forward({ type: 'core-port', session }, event.ports))
ipcRenderer.on('core-gone', (_event, { session }: { session: number }) => forward({ type: 'core-gone', session }))
// Spec §6.2's accessibility mode, the same way; the page takes it only from `event.source === window` too.
ipcRenderer.on('a11y', (_event, on: boolean) => window.postMessage({ type: 'a11y', on }, window.location.origin))

// One use of the narrow clipboard writer follows a trusted Copy action in a reader. Text controls and arbitrary
// renderer calls cannot arm it; main still authenticates the app's exact main frame and byte bounds.
let clipboardGesture = false
let clipboardTokenSerial = 0
let clipboardToken: string | undefined
const armCopy = () => {
  clipboardGesture = true
  setTimeout(() => { clipboardGesture = false }, 0)
}
window.addEventListener('keydown', event => {
  if (!event.isTrusted || event.isComposing || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'c' || !(event.ctrlKey || event.metaKey) || !(event.target instanceof Element)) return
  const target = event.target
  if (target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return
  if (target.closest('[data-card]')) armCopy()
}, { capture: true })
window.addEventListener('click', event => {
  if (!event.isTrusted || !(event.target instanceof Element) || !event.target.closest('[data-clipboard-copy="true"]')) return
  armCopy()
}, { capture: true })
window.addEventListener('keydown', event => {
  if (!event.isTrusted || event.isComposing || event.key !== 'Enter' || !(event.target instanceof Element)) return
  const active = event.target.getAttribute('aria-activedescendant')
  const command = active ? document.getElementById(active) : event.target.closest('[role="menuitem"]')
  if (command?.getAttribute('data-clipboard-copy') !== 'true') return
  armCopy()
}, { capture: true })

// Files and folders dropped anywhere on the window: their real paths, read here (only a trusted drop has them), go to
// main, which checks them as it does the dialogs' choices. A file drag's default, a file:// navigation, is cancelled
// here, and main refuses every navigation besides. Text and link drags keep their defaults and open nothing.
const dropped = new Set<(drop: DroppedPaths) => void>()
const TEST_DROP = 'application/x-typose-test-drop'
const files = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')
window.addEventListener('dragover', event => {
  if (!files(event)) return
  event.preventDefault()
  event.dataTransfer!.dropEffect = 'copy'
}, { capture: true })
window.addEventListener('drop', event => {
  if (!files(event)) return
  event.preventDefault()
  const data = event.dataTransfer!
  // The test-hooks build takes a page script's drop as naming the items it lists: a script's File has no path.
  const test = __TEST_HOOKS__ && !event.isTrusted ? data.getData(TEST_DROP) : ''
  if (!event.isTrusted && !test) return
  const items: unknown = test ? JSON.parse(test) : [...data.items].filter(item => item.kind === 'file').map(item => {
    const file = item.getAsFile()
    return { path: file ? webUtils.getPathForFile(file) : '', folder: !!item.webkitGetAsEntry()?.isDirectory }
  })
  void ipcRenderer.invoke('drop-paths', items).then((drop: DroppedPaths | null) => { if (drop) for (const cb of dropped) cb(drop) }, () => {})
}, { capture: true })

// Z79: a hand-off needs user activation. A trusted primary-button release, or Enter/Space, on a `data-handoff` control
// arms one token, which main spends on the next hand-off within a second. Both listeners run in the capture phase,
// before React Aria's press handlers call the bridge. Page script can't make a trusted event or read the token.
let handoffToken: string | undefined
/** The press was on the warning sheet's Open with… (`data-handoff="warned"`): only `openWarned` takes its token, and it
 *  takes no other, so the press that opened the sheet can't also hand the file off. */
let handoffWarned = false
const armHandoff = (event: Event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return
  // A combobox (the palette) names its highlighted row with aria-activedescendant; Enter there is that row's activation.
  const active = event instanceof KeyboardEvent && event.key === 'Enter' ? event.target.getAttribute('aria-activedescendant') : null
  const control = (active ? document.getElementById(active) : event.target)?.closest('[data-handoff="true"], [data-handoff="warned"]')
  if (!control) return
  if (event instanceof PointerEvent && event.button !== 0) return
  if (event instanceof KeyboardEvent && (event.repeat || event.isComposing || (event.key !== 'Enter' && event.key !== ' '))) return
  const token = crypto.randomUUID()
  handoffToken = token
  handoffWarned = control.getAttribute('data-handoff') === 'warned'
  ipcRenderer.send('handoff-gesture', token)
  setTimeout(() => { if (handoffToken === token) handoffToken = undefined }, 1000)
}
window.addEventListener('pointerup', armHandoff, { capture: true })
window.addEventListener('keydown', armHandoff, { capture: true })
const takeHandoff = (warned = false) => {
  const token = handoffWarned === warned ? handoffToken : undefined
  handoffToken = undefined
  return token
}

const typose: TyposeApi = {
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  changeSetting: (key, value, revision) => ipcRenderer.invoke('change-setting', key, value, revision),
  exportTheme: (name, tokens) => ipcRenderer.invoke('export-theme', name, tokens),
  setChromeTheme: (dark, canvas, text) => ipcRenderer.invoke('chrome-theme', dark, canvas, text),
  zoom: action => ipcRenderer.send('zoom', action),
  fullScreen: () => ipcRenderer.invoke('full-screen'),
  loadSession: () => ipcRenderer.invoke('load-session'),
  saveSession: (session) => ipcRenderer.invoke('save-session', session),
  onSessionCapture: (cb) => {
    const listener = (_event: unknown, request: number) => { void Promise.resolve().then(cb).catch(() => false).finally(() => ipcRenderer.send('session-captured', request)) }
    ipcRenderer.on('capture-session', listener)
    return () => void ipcRenderer.off('capture-session', listener)
  },
  launchPaths: () => ipcRenderer.invoke('launch-paths'),
  onOpenPath: (cb) => {
    const listener = (_event: unknown, path: string) => cb(path)
    ipcRenderer.on('open-path', listener)
    return () => void ipcRenderer.off('open-path', listener)
  },
  openDialog: () => ipcRenderer.invoke('open-dialog'),
  folderDialog: () => ipcRenderer.invoke('folder-dialog'),
  onDrop: (cb) => {
    dropped.add(cb)
    return () => void dropped.delete(cb)
  },
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  showInFolder: (subject) => ipcRenderer.invoke('show-in-folder', subject, takeHandoff()),
  openWithDefault: (subject) => ipcRenderer.invoke('open-with-default', subject, takeHandoff()),
  openWarned: (subject) => ipcRenderer.invoke('open-warned', subject, takeHandoff(true)),
  dropHandoff: () => { handoffToken = undefined },
  copyImagePath: (subject) => ipcRenderer.invoke('copy-image-path', subject, takeHandoff()),
  // The press spends its hand-off token now, opening one save in main; the bytes follow when drawn, with the slot id.
  beginSave: () => {
    const token = takeHandoff()
    if (!token) return null
    const slot = crypto.randomUUID()
    ipcRenderer.send('save-begin', token, slot)
    return slot
  },
  saveImage: (png, name, slot) => ipcRenderer.invoke('save-image', png, name, slot),
  beginClipboardWrite: () => {
    if (!clipboardGesture) return null
    clipboardGesture = false
    const token = `${++clipboardTokenSerial}:${crypto.randomUUID()}`
    clipboardToken = token
    return token
  },
  cancelClipboardWrite: (token) => { if (clipboardToken === token) clipboardToken = undefined },
  writeClipboardText: (text, token) => {
    if (typeof token !== 'string' || clipboardToken !== token) return Promise.resolve(false)
    clipboardToken = undefined
    return ipcRenderer.invoke('write-clipboard', text)
  },
  printDocument: (title, blocks, pages, confirmed) => ipcRenderer.invoke('print-document', title, blocks, pages, confirmed),
  drawDiagram: (source, width) => ipcRenderer.invoke('draw-diagram', source, width),
  mark: (name, t) => ipcRenderer.send('mark', name, t),
  onShown: (cb) => void ipcRenderer.once('shown', () => cb()),
  onCommand: (cb) => {
    const listener = (_event: unknown, command: Command) => {
      if (command === 'copy') armCopy()
      cb(command)
    }
    ipcRenderer.on('command', listener)
    return () => void ipcRenderer.off('command', listener)
  }
}
contextBridge.exposeInMainWorld('typose', typose)
