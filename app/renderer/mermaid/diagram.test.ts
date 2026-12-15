import { describe, expect, it } from 'vitest'
import { FRAME_SRC } from './diagram'
import { groupContainsItself } from './draw'

const n = (id: string, parentId?: string) => ({ id, parentId })

describe('groupContainsItself', () => {
  it('finds two groups that sit in each other', () => {
    expect(groupContainsItself([n('A', 'B'), n('B', 'A'), n('x', 'A')])).toBe(true)
  })

  it('finds a loop through three groups', () => {
    expect(groupContainsItself([n('A', 'C'), n('B', 'A'), n('C', 'B'), n('x', 'A')])).toBe(true)
  })

  it('finds a loop reachable only from a later node', () => {
    expect(groupContainsItself([n('top'), n('x', 'top'), n('P', 'Q'), n('Q', 'R'), n('R', 'Q')])).toBe(true)
  })

  it('finds a group that sits in itself', () => {
    expect(groupContainsItself([n('x', 'A'), n('A', 'A')])).toBe(true)
  })

  it('finds a loop through the second entry for one id', () => {
    expect(groupContainsItself([n('A', 'top'), n('top'), n('B', 'A'), n('A', 'B')])).toBe(true)
  })

  it('passes deep nesting without a loop', () => {
    expect(groupContainsItself([n('x', 'D'), n('y', 'D'), n('D', 'C'), n('C', 'B'), n('z', 'B'), n('B', 'A'), n('A')])).toBe(false)
  })

  it('passes a group reached by two paths', () => {
    expect(groupContainsItself([n('D', 'B'), n('D', 'C'), n('B', 'A'), n('C', 'A'), n('A'), n('x', 'D')])).toBe(false)
  })

  it('passes no nodes, and nodes in no group or in a group it does not list', () => {
    expect(groupContainsItself([])).toBe(false)
    expect(groupContainsItself([n('A'), n('x', 'A'), n('y', 'missing')])).toBe(false)
  })

  it('returns on 10,000 groups in a chain, with and without a closing link', () => {
    const chain = Array.from({ length: 10_000 }, (_, i) => n(`s${i}`, i < 9_999 ? `s${i + 1}` : undefined))
    expect(groupContainsItself(chain)).toBe(false)
    expect(groupContainsItself([...chain.slice(0, -1), n('s9999', 's0')])).toBe(true)
  })
})

describe('FRAME_SRC', () => {
  it('takes an HTML document in base64 and nothing else', () => {
    for (const src of ['data:text/html;base64,PGh0bWw+', 'data:text/html;charset=UTF-8;base64,PGh0bWw+PC9odG1sPg=='])
      expect(FRAME_SRC.test(src), src).toBe(true)
    for (const src of ['data:text/html,<script>alert(1)</script>', 'data:text/html,PGh0bWw+', 'data:text/html;charset=UTF-8,<svg/>', 'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,PGh0bWw+\n', 'data:text/html;base64,PGh0bW==w+', 'data:text/html;base64,PGh0bWw+;x', ' data:text/html;base64,PGh0bWw+',
      'DATA:text/html;base64,PGh0bWw+', 'about:blank', 'javascript:alert(1)', 'https://example.invalid/'])
      expect(FRAME_SRC.test(src), src).toBe(false)
  })
})
