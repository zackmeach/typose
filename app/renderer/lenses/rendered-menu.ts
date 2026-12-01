// Rendered's right-click menu (brief §5.2) and the PNG a diagram copies or saves as. The menu wears the lenses' one menu
// look (style.css .lens-menu) and sits in the lens's host, so it never leaves the card.
import { MAX_PNG_BYTES } from '../../shared/protocol'

/** A diagram is drawn at twice the size Mermaid laid it out at, and refused past this many pixels: 4,096 × 4,096. */
export const MAX_DIAGRAM_PIXELS = 16_777_216

export interface MenuItem {
  label: string
  /** What the press arms in the preload: `copy` the clipboard write, `handoff` the token Copy path and Save spend in main. */
  gesture: 'copy' | 'handoff'
  /** Why it can't run, said after its label; the item is then off. */
  off?: string
  run(): void
}

/**
 * Opens a menu in `host` at the client point (x, y), moved in from any edge it would cross, with its first item
 * focused. Choosing an item closes the menu and runs it; Escape or Tab closes it; both return focus to `trigger`. A press
 * anywhere else, or the focus moving to an element outside it, closes it where it is. `closed` is told once, however it
 * closes. Returns its close.
 */
export function openMenu(host: HTMLElement, label: string, items: MenuItem[], x: number, y: number, trigger: HTMLElement, closed: () => void): (restore: boolean) => void {
  const menu = Object.assign(document.createElement('div'), { className: 'lens-menu md-context-menu' })
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', label)
  const done = new AbortController()
  const close = (restore: boolean) => {
    if (done.signal.aborted) return
    done.abort()
    menu.remove()
    closed()
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true })
  }
  for (const item of items) {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: item.off ? `${item.label} · ${item.off}` : item.label, disabled: !!item.off })
    button.setAttribute('role', 'menuitem')
    if (item.gesture === 'copy') button.dataset.clipboardCopy = 'true'
    else button.dataset.handoff = 'true'
    button.addEventListener('click', () => { close(true); item.run() })
    menu.append(button)
  }
  menu.addEventListener('keydown', event => {
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 } as Record<string, number | undefined>)[event.key]
    if (event.key === 'Escape' || event.key === 'Tab') close(true)
    else if (to !== undefined) buttons[(to + buttons.length) % buttons.length]?.focus()
    else return
    event.preventDefault()
    event.stopPropagation()
  })
  window.addEventListener('pointerdown', event => { if (!(event.target instanceof Node) || !menu.contains(event.target)) close(false) }, { capture: true, signal: done.signal })
  // The focus moving to somewhere outside it (F10 or a lone Alt to the menu bar) closes it there too.
  menu.addEventListener('focusout', event => { if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) close(false) })
  host.append(menu)
  const box = host.getBoundingClientRect()
  menu.style.left = `${Math.max(0, Math.min(x - box.left, host.clientWidth - menu.offsetWidth))}px`
  menu.style.top = `${Math.max(0, Math.min(y - box.top, host.clientHeight - menu.offsetHeight))}px`
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  return close
}

const SVG = 'http://www.w3.org/2000/svg'

/** The SVG Mermaid drew and the size it laid it out at, read from its frame's `data:` document (mermaid/diagram.ts) and
 *  parsed inert: nothing in it runs or loads. */
export function diagramSvg(frame: HTMLIFrameElement): { svg: Element; width: number; height: number } | undefined {
  const src = frame.getAttribute('src') ?? ''
  const comma = src.indexOf(',')
  if (!src.startsWith('data:text/html;') || !src.slice(0, comma).endsWith(';base64')) return
  try {
    const html = new TextDecoder().decode(Uint8Array.from(atob(src.slice(comma + 1)), c => c.charCodeAt(0)))
    const svg = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild
    const [, , width, height] = (svg?.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
    if (svg?.namespaceURI !== SVG || svg.localName !== 'svg' || !(width > 0 && height > 0)) return
    return { svg, width, height }
  } catch {
    return undefined
  }
}

/** The pixels a diagram's PNG has: twice its laid-out size, each way. */
export const diagramPixels = (drawn: { width: number; height: number }) => Math.ceil(drawn.width * 2) * Math.ceil(drawn.height * 2)

/**
 * The diagram as a PNG at twice its laid-out size, on `background`. The SVG goes to an image through a blob: URL (the
 * CSP's img-src allows blob:), which Chromium draws as a static image: no script, no external load, and a same-origin
 * source, so the canvas stays readable.
 */
export async function diagramPng(drawn: { svg: Element; width: number; height: number }, background: string): Promise<Blob> {
  const width = Math.ceil(drawn.width * 2), height = Math.ceil(drawn.height * 2)
  if (width * height > MAX_DIAGRAM_PIXELS) throw new Error('Diagram is over the 16.8-megapixel image limit')
  const svg = drawn.svg.cloneNode(true) as Element
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.removeAttribute('style') // Mermaid's max-width would shrink it inside the image
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }))
  const canvas = new OffscreenCanvas(width, height)
  try {
    const image = new Image()
    await new Promise((loaded, failed) => {
      image.onload = loaded
      image.onerror = () => failed(new Error('the diagram could not be drawn'))
      image.src = url
    })
    const context = canvas.getContext('2d')
    if (!context) throw new Error('the diagram could not be drawn')
    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    // Chromium encodes in an idle period, which follows a frame: on a still page (a key press, not a pointer) the first
    // came only after its 1 s fallback, past the hand-off's second. A frame each vsync until it's done gives it one.
    let encoding = true
    const frame = () => { if (encoding) requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    const png = await canvas.convertToBlob({ type: 'image/png' }).finally(() => { encoding = false })
    if (png.size > MAX_PNG_BYTES) throw new Error('Diagram image is over the 16 MiB limit')
    return png
  } finally {
    canvas.width = canvas.height = 0 // its bitmap goes now, not at the next collection
    URL.revokeObjectURL(url)
  }
}
