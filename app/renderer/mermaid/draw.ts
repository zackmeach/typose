// The drawing page (main/draw.ts): Mermaid draws here, in a hidden window in a process of its own, which main ends past a
// stated time or memory. The page has no preload and no IPC; main runs `typoseDraw` and reads what it resolves to.
// Mermaid runs at securityLevel 'sandbox' (spec §4.6, §14 D7): the diagram is an iframe whose data: document can run no
// script. maxTextSize and maxEdges stay at Mermaid's defaults.
import mermaid from 'mermaid'

/**
 * Whether a group contains itself, directly or through others (A in B in … in A), given each node and the group it sits
 * in. An id listed twice is one node, as in the layout, so it sits in both groups. Iterative, with a visited set, so a
 * long or looping list can neither loop the check nor overflow the stack.
 */
export function groupContainsItself(nodes: readonly { id: string; parentId?: string }[]): boolean {
  const parents = new Map<string, string[]>()
  for (const { id, parentId } of nodes) {
    const list = parents.get(id) ?? []
    if (parentId !== undefined) list.push(parentId)
    parents.set(id, list)
  }
  const done = new Set<string>()
  for (const root of parents.keys()) {
    if (done.has(root)) continue
    const path = new Set([root])
    const stack: [string, number][] = [[root, 0]]
    while (stack.length) {
      const top = stack[stack.length - 1]
      const parent = parents.get(top[0])![top[1]++]
      if (parent === undefined) {
        path.delete(top[0])
        done.add(top[0])
        stack.pop()
      } else if (path.has(parent)) return true
      else if (parents.has(parent) && !done.has(parent)) {
        path.add(parent)
        stack.push([parent, 0])
      }
    }
  }
  return false
}

/** The most blocks a block diagram may lay out, counting each cell of a `space:N`, and the deepest a block may nest. */
export const MAX_BLOCKS = 200
export const MAX_BLOCK_NESTING = 10

const TOO_MANY = `more than ${MAX_BLOCKS} blocks to lay out`

type Blocks = readonly { children?: Blocks }[]

/**
 * Whether a block diagram may ask for more than MAX_BLOCKS blocks through its `space:N`s, read from the text alone,
 * since Mermaid makes the N blocks of a `space:N` while it parses. It errs towards yes. Before Mermaid reads a diagram it
 * drops every directive and some `;`, which joins the text on either side: so every `;` is dropped here, and a directive
 * written straight after a letter, digit or colon counts as too many. Then a text with no `block` in it is no block
 * diagram; in one that is, every `space:N` counts, one in a label too, and an N of more than 6 digits is too many
 * without being read.
 */
export function spacesPastBound(source: string): boolean {
  const text = source.replaceAll(';', '')
  if (/[a-z\d:]%%\{/i.test(text)) return true
  if (!/block/i.test(text)) return false
  let count = 0
  for (const [, digits] of text.matchAll(/space:(\d+)/gi)) if (digits.length > 6 || (count += Number(digits)) > MAX_BLOCKS) return true
  return false
}

/**
 * Why Mermaid cannot lay out a block diagram in reasonable time, or undefined, given the blocks its parse produced. It
 * draws every block once to measure it (by then a `space:N` is N blocks), and sizes a block twice over for each group
 * around it. Each list counts by its length and the walk stops past a bound, so a huge list is never walked.
 */
export function blocksPastBound(blocks: Blocks): string | undefined {
  let count = 0
  const lists: [Blocks, number][] = [[blocks, 0]]
  for (let next = lists.pop(); next; next = lists.pop()) {
    const [list, nesting] = next
    if ((count += list.length) > MAX_BLOCKS) return TOO_MANY
    if (nesting > MAX_BLOCK_NESTING) return `blocks nested more than ${MAX_BLOCK_NESTING} deep`
    for (const block of list) if (block.children?.length) lists.push([block.children, nesting + 1])
  }
  return undefined
}

// suppressErrorRendering: Mermaid's own error diagram would also leave its measuring iframe in document.body.
mermaid.initialize({ startOnLoad: false, securityLevel: 'sandbox', suppressErrorRendering: true,
  htmlLabels: false, flowchart: { htmlLabels: false },
  secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels', 'flowchart'] })
let nextId = 0

/** The test-hooks build's draws that never end, for e2e: one spins, one keeps 160 MiB more each second. */
const stall = __TEST_HOOKS__ ? (source: string) => {
  if (source === 'typose-test-draw-spin') for (;;) { /* until main ends this process */ }
  if (source !== 'typose-test-draw-grow') return
  const kept: Uint8Array[] = [], start = performance.now()
  for (;;) while (kept.length < (performance.now() - start) * 0.16) kept.push(new Uint8Array(1 << 20).fill(1))
} : undefined

/**
 * One diagram, its source as base64 UTF-8, laid out in a container `width` px wide (Gantt takes its width from there):
 * the `src` of the sandboxed frame Mermaid drew, or why there is none. Main runs one at a time.
 */
async function draw(source64: string, width: number): Promise<{ src: string } | { problem: string }> {
  try {
    const source = new TextDecoder().decode(Uint8Array.from(atob(source64), c => c.charCodeAt(0)))
    stall?.(source.trim())
    // Mermaid measures in an iframe it puts in the body, as wide as the body.
    document.body.style.margin = '0'
    document.body.style.width = `${width}px`
    if (spacesPastBound(source)) throw new Error(`Diagram source kept · ${TOO_MANY}`)
    // Mermaid cannot lay out a group that contains itself, so its own parse is asked first, for the nodes its layout will
    // place and the group each sits in; a parse error throws here. The first parse is Mermaid's public one, which resets the
    // configuration and applies this source's own directives and front matter, as a render does, so the check reads the
    // diagram under the configuration it will be drawn under. A block diagram's blocks are counted from the same parse.
    await mermaid.parse(source)
    const { db, type } = await mermaid.mermaidAPI.getDiagramFromText(source)
    const layout = db as { getData?: () => { nodes?: { id: string; parentId?: string }[] } }
    const nodes = typeof layout.getData === 'function' ? (await layout.getData())?.nodes ?? [] : []
    if (groupContainsItself(nodes)) throw new Error('Diagram source kept · a group in it contains itself')
    const past = type === 'block' ? blocksPastBound((db as { getBlocks: () => Blocks }).getBlocks()) : undefined
    if (past) throw new Error(`Diagram source kept · ${past}`)
    const { svg } = await mermaid.render(`mermaid-${nextId++}`, source)
    // Sandbox mode returns one <iframe sandbox src="data:text/html;base64,…"> with the SVG encoded inside. Only its
    // `src` leaves this page; the app page checks it and builds the frame itself.
    const t = document.createElement('template')
    t.innerHTML = svg
    const frame = t.content.firstElementChild
    const src = frame?.getAttribute('src')
    if (t.content.childElementCount !== 1 || frame?.tagName !== 'IFRAME' || !frame.hasAttribute('sandbox') || !src?.startsWith('data:text/html;'))
      throw new Error('Mermaid did not return a sandboxed frame')
    return { src }
  } catch (err) {
    return { problem: err instanceof Error ? err.message : String(err) }
  }
}

;(globalThis as { typoseDraw?: typeof draw }).typoseDraw = draw
