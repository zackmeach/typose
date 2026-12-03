import { describe, expect, it } from 'vitest'
import { MAX_BLOCKS, MAX_BLOCK_NESTING, blocksPastBound, groupContainsItself } from './diagram'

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

describe('blocksPastBound', () => {
  type Block = { children?: Block[] }
  const cells = (count: number): Block[] => Array.from({ length: count }, () => ({}))
  const group = (children: Block[]): Block => ({ children })
  const nested = (depth: number) => { let top: Block = {}; for (let i = 0; i < depth; i++) top = group([top]); return [top] }
  const TOO_MANY = `more than ${MAX_BLOCKS} blocks to lay out`

  it('passes the bound, just under it and an empty diagram, and refuses one block past it', () => {
    expect(blocksPastBound(cells(MAX_BLOCKS))).toBeUndefined()
    expect(blocksPastBound(cells(MAX_BLOCKS - 1))).toBeUndefined()
    expect(blocksPastBound([])).toBeUndefined()
    expect(blocksPastBound(cells(MAX_BLOCKS + 1))).toBe(TOO_MANY)
  })

  it('counts the blocks in groups and the groups themselves, and a span as one block', () => {
    // Two groups, one holding a group and a block that spans a huge number of columns: 4 blocks plus the cells.
    const span = { widthInColumns: 1e12, children: [] }
    const rest = MAX_BLOCKS - 4
    expect(blocksPastBound([group(cells(rest / 2)), group([group(cells(rest / 2)), span])])).toBeUndefined()
    expect(blocksPastBound([group(cells(rest / 2)), group([group(cells(rest / 2 + 1)), span])])).toBe(TOO_MANY)
  })

  it(`passes blocks nested ${MAX_BLOCK_NESTING} deep and refuses one level more, wherever it sits`, () => {
    expect(blocksPastBound(nested(MAX_BLOCK_NESTING))).toBeUndefined()
    expect(blocksPastBound(nested(MAX_BLOCK_NESTING + 1))).toBe(`blocks nested more than ${MAX_BLOCK_NESTING} deep`)
    expect(blocksPastBound([{}, group(cells(3)), ...nested(MAX_BLOCK_NESTING + 1)])).toBe(`blocks nested more than ${MAX_BLOCK_NESTING} deep`)
  })

  it('refuses a list too long to walk by its length alone, at the top and in a group', () => {
    const huge: Block[] = []
    huge.length = 2 ** 32 - 1
    expect(blocksPastBound(huge)).toBe(TOO_MANY)
    expect(blocksPastBound([{}, group(huge)])).toBe(TOO_MANY)
  })
})
