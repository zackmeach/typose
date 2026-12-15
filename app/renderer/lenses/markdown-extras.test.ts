import { afterEach, expect, it, vi } from 'vitest'
import { LensBudget } from './lens-budget'
import { markdownExtras } from './markdown-extras'

// The math module sanitizes with the page's window as it loads; no formula is drawn here.
vi.mock('../math/math', () => ({ renderMath: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

const source = 'flowchart LR\n  A --> B'
const element = () => ({ replaceChildren() {}, append() {}, setAttribute() {}, classList: { add() {} } })
/** A page whose bridge draws with `drawDiagram`; what it returns makes a view's root, holding one Mermaid block in `host`. */
function page(drawDiagram: () => Promise<unknown>) {
  vi.stubGlobal('window', { typose: { drawDiagram } })
  vi.stubGlobal('document', { createElement: element, createElementNS: element, body: { clientWidth: 700 } })
  return (host = element()) => {
    const code = { classList: { contains: (name: string) => name === 'language-mermaid' }, textContent: source, parentElement: { ...host, clientWidth: 700 } }
    return { querySelectorAll: (selector: string) => selector === 'pre > code' ? [code] : [] } as unknown as HTMLElement
  }
}

it('while a diagram draws, the core holds its own kept charge and nothing for the drawing process', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  let settle!: (result: { ok: false; problem: string }) => void
  const drawDiagram = vi.fn(() => new Promise(done => { settle = done }))
  const done = markdownExtras(page(drawDiagram)(), () => true, bytes => budget.growRendered(1, bytes))
  await vi.waitFor(() => expect(drawDiagram).toHaveBeenCalled())
  expect(totals).toEqual([10 + (16 << 20) + source.length * 512])
  settle({ ok: false, problem: 'Diagram source kept · stopped after 5 s' })
  await done
  expect(totals).toHaveLength(1)
})

it('a diagram whose view has gone by its turn is not drawn', async () => {
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  let settle!: (result: { ok: false; problem: string }) => void
  const drawDiagram = vi.fn(() => new Promise(done => { settle = done }))
  const view = page(drawDiagram)
  const first = markdownExtras(view(), () => true, bytes => budget.growRendered(1, bytes))
  await vi.waitFor(() => expect(drawDiagram).toHaveBeenCalledTimes(1))
  // A second view's diagram waits behind that draw: its block shows the source meanwhile. Then the view goes.
  let shown = true
  const showsSource = vi.fn()
  const second = markdownExtras(view({ ...element(), replaceChildren: showsSource }), () => shown, bytes => budget.growRendered(1, bytes))
  await vi.waitFor(() => expect(showsSource).toHaveBeenCalledTimes(1))
  shown = false
  settle({ ok: false, problem: 'Diagram source kept · stopped after 5 s' })
  await first
  // Its turn comes: the source is shown again with the reason, and nothing was drawn for it.
  await vi.waitFor(() => expect(showsSource).toHaveBeenCalledTimes(2))
  expect(drawDiagram).toHaveBeenCalledTimes(1)
  await second
})

it("a diagram's length doesn't count the fence's final newline, and a longer one says it is too long", async () => {
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const drawDiagram = vi.fn(async () => ({ ok: false, problem: 'Diagram source kept · stopped after 5 s' }))
  page(drawDiagram)
  const hosts = [32_768, 32_769].map(length => {
    const host = { ...element(), clientWidth: 700, title: '' }
    const code = { classList: { contains: (name: string) => name === 'language-mermaid' }, textContent: `${'x'.repeat(length)}\n`, parentElement: host }
    return { host, root: { querySelectorAll: (selector: string) => selector === 'pre > code' ? [code] : [] } as unknown as HTMLElement }
  })
  for (const { root } of hosts) await markdownExtras(root, () => true, bytes => budget.growRendered(1, bytes))
  expect(drawDiagram).toHaveBeenCalledTimes(1)
  expect(drawDiagram).toHaveBeenCalledWith('x'.repeat(32_768), 700)
  expect(hosts[1].host.title).toBe('Diagram source kept · longer than 32,768 characters')
})
