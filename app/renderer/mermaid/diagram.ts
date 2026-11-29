// Mermaid (spec §4.6, §14 D7): lazy-loaded on the first diagram, at securityLevel 'sandbox' — the diagram is drawn
// inside an iframe whose data: document can run no script. maxTextSize and maxEdges stay at Mermaid's defaults.
type Mermaid = (typeof import('mermaid'))['default']
let loading: Promise<Mermaid> | undefined
let nextId = 0
let turn: Promise<unknown> = Promise.resolve()

function showSource(el: HTMLElement, source: string, problem?: string): void {
  const pre = document.createElement('pre')
  pre.className = 'diagram-source'
  pre.textContent = source
  if (problem === undefined) return el.replaceChildren(pre)
  const marker = document.createElement('span')
  marker.className = 'problem'
  marker.title = problem
  marker.textContent = '⚠'
  el.replaceChildren(marker, pre)
}

/** Diagram types whose parse lists subgraphs by member, and whose layout cannot place subgraphs that contain each other. */
const NESTING = new Set(['flowchart-v2', 'flowchart-elk', 'er'])

/**
 * Whether a subgraph contains itself, directly or through others (A in B in … in A). Iterative, with a visited set, so
 * a long or looping membership list can neither loop the check nor overflow the stack.
 */
export function subgraphsContainEachOther(subgraphs: readonly { id: string; nodes: readonly string[] }[]): boolean {
  const members = new Map<string, readonly string[]>()
  for (const { id, nodes } of subgraphs) members.set(id, (members.get(id) ?? []).concat(nodes))
  const done = new Set<string>()
  for (const root of members.keys()) {
    if (done.has(root)) continue
    const path = new Set([root])
    const stack: [string, number][] = [[root, 0]]
    while (stack.length) {
      const top = stack[stack.length - 1]
      const child = members.get(top[0])![top[1]++]
      if (child === undefined) {
        path.delete(top[0])
        done.add(top[0])
        stack.pop()
      } else if (path.has(child)) return true
      else if (members.has(child) && !done.has(child)) {
        path.add(child)
        stack.push([child, 0])
      }
    }
  }
  return false
}

/** The source shows until the diagram is ready; a render error shows the source plus a problem marker. */
export async function renderDiagram(el: HTMLElement, source: string): Promise<void> {
  showSource(el, source)
  loading ??= import('mermaid').then(({ default: mermaid }) => {
    // suppressErrorRendering: Mermaid's own error diagram would also leave its measuring iframe in document.body.
    mermaid.initialize({ startOnLoad: false, securityLevel: 'sandbox', suppressErrorRendering: true,
      htmlLabels: false, flowchart: { htmlLabels: false },
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels', 'flowchart'] })
    return mermaid
  })
  try {
    const mermaid = await loading
    // Mermaid cannot lay out subgraphs that contain each other, so its own parse is asked first; a parse error throws
    // here. Parse and render share one turn, as in Mermaid's own queue: a parse resets state a render in flight may read.
    const drawn = turn.then(async () => {
      const { type, db } = await mermaid.mermaidAPI.getDiagramFromText(source)
      const subgraphs = NESTING.has(type) ? (db as { getSubGraphs(): { id: string; nodes: string[] }[] }).getSubGraphs() : []
      if (subgraphsContainEachOther(subgraphs)) throw new Error('Diagram source kept · its subgraphs contain each other')
      return mermaid.render(`mermaid-${nextId++}`, source)
    })
    turn = drawn.catch(() => {})
    const { svg } = await drawn
    // Sandbox mode returns one <iframe sandbox src="data:text/html;base64,…"> with the SVG encoded inside.
    // Parse it inert and insert nothing else, so a Mermaid change can't put markup into the app's DOM.
    const t = document.createElement('template')
    t.innerHTML = svg
    const frame = t.content.firstElementChild
    const ok = t.content.childElementCount === 1 && frame?.tagName === 'IFRAME' && frame.hasAttribute('sandbox')
    if (!ok || !frame.getAttribute('src')?.startsWith('data:text/html;')) throw new Error('Mermaid did not return a sandboxed frame')
    // Mermaid sets sandbox="allow-top-navigation-by-user-activation allow-popups". Drop both: a clicked diagram link to
    // about:blank (Mermaid's rewrite of javascript:) navigates the app's top frame, and Electron emits no will-navigate
    // or will-frame-navigate for it. Diagram links go dead; a read-only viewer loses nothing.
    frame.setAttribute('sandbox', '')
    frame.setAttribute('title', 'Mermaid diagram')
    el.replaceChildren(frame)
  } catch (err) {
    showSource(el, source, err instanceof Error ? err.message : String(err))
  }
}
