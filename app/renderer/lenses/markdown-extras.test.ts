import { afterEach, expect, it, vi } from 'vitest'
import { LensBudget } from './lens-budget'
import { markdownExtras } from './markdown-extras'

// The math module sanitizes with the page's window as it loads; no formula is drawn here.
vi.mock('../math/math', () => ({ renderMath: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it('while a diagram draws, the core holds its own kept charge and nothing for the drawing process', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  let settle!: (result: { ok: false; problem: string }) => void
  const drawDiagram = vi.fn(() => new Promise(done => { settle = done }))
  const element = () => ({ replaceChildren() {}, append() {}, setAttribute() {}, classList: { add() {} } })
  vi.stubGlobal('window', { typose: { drawDiagram } })
  vi.stubGlobal('document', { createElement: element, createElementNS: element, body: { clientWidth: 700 } })
  const source = 'flowchart LR\n  A --> B'
  const code = { classList: { contains: (name: string) => name === 'language-mermaid' }, textContent: source, parentElement: { ...element(), clientWidth: 700 } }
  const root = { querySelectorAll: (selector: string) => selector === 'pre > code' ? [code] : [] }
  const done = markdownExtras(root as unknown as HTMLElement, () => true, bytes => budget.growRendered(1, bytes))
  await vi.waitFor(() => expect(drawDiagram).toHaveBeenCalled())
  expect(totals).toEqual([10 + (16 << 20) + source.length * 512])
  settle({ ok: false, problem: 'Diagram source kept · stopped after 5 s' })
  await done
  expect(totals).toHaveLength(1)
})
