// Mermaid (spec §4.6, §14 D7) draws in main's drawing process (main/draw.ts, mermaid/draw.ts), never in this page. What
// comes back is the `src` of a sandboxed iframe whose data: document can run no script; this page builds the frame itself.
import { iconElement } from '../icons'
import { DRAW_MEMORY } from '../../shared/protocol'
import { diagramSvg } from '../lenses/rendered-menu'
let turn: Promise<unknown> = Promise.resolve()

function showSource(el: HTMLElement, source: string, problem?: string): void {
  const pre = document.createElement('pre')
  pre.className = 'diagram-source'
  pre.textContent = source
  if (problem === undefined) return el.replaceChildren(pre)
  const marker = document.createElement('span')
  marker.className = 'problem'
  marker.title = problem
  marker.setAttribute('role', 'img'); marker.setAttribute('aria-label', 'Problem')
  marker.append(iconElement('warning'))
  el.replaceChildren(marker, pre)
}

/** The one `src` a diagram's frame takes: an HTML document in base64, and nothing else. */
const FRAME_SRC = /^data:text\/html;(charset=UTF-8;)?base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * The source shows until the diagram is ready; a render error shows the source plus a problem marker. The page draws one
 * diagram at a time, and `reserve` pays the drawing process's memory stop while each is in flight: once per draw, not
 * once per queued one.
 */
export async function renderDiagram(el: HTMLElement, source: string, reserve: (bytes: number) => Promise<boolean>): Promise<void> {
  showSource(el, source)
  const drawn = turn.then(async () => {
    if (!await reserve(DRAW_MEMORY)) throw new Error('Diagram source kept · rendering budget exceeded')
    try {
      return await window.typose.drawDiagram(source, el.clientWidth || document.body.clientWidth)
    } finally {
      await reserve(-DRAW_MEMORY)
    }
  })
  turn = drawn.catch(() => {})
  try {
    const result = await drawn
    if (!result.ok) throw new Error(result.problem)
    if (!FRAME_SRC.test(result.src)) throw new Error('Mermaid did not return a sandboxed frame')
    const frame = document.createElement('iframe')
    // No sandbox token: Mermaid's allow-top-navigation-by-user-activation would let a clicked diagram link to about:blank
    // (Mermaid's rewrite of javascript:) navigate the app's top frame, and Electron emits no will-navigate or
    // will-frame-navigate for it. Diagram links go dead; a read-only viewer loses nothing.
    frame.setAttribute('sandbox', '')
    frame.setAttribute('title', 'Mermaid diagram')
    // The block, not the frame, takes the keyboard and the pointer (markdown-extras.css), so Rendered hears the
    // right-click and Shift+F10 its menu answers; the frame's own document hears nothing.
    frame.setAttribute('tabindex', '-1')
    frame.setAttribute('src', result.src)
    // As tall as Mermaid laid it out, read here from the drawing itself.
    const size = diagramSvg(frame)
    if (size) frame.style.height = `${size.height}px`
    el.tabIndex = 0
    el.setAttribute('role', 'img')
    el.setAttribute('aria-label', 'Mermaid diagram')
    el.replaceChildren(frame)
  } catch (err) {
    showSource(el, source, err instanceof Error ? err.message : String(err))
  }
}
