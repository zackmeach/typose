import { describe, expect, it } from 'vitest'
import { MAX_BLOCKS, MAX_BLOCK_NESTING, blocksPastBound, groupContainsItself, spacesPastBound } from './diagram'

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

describe('spacesPastBound', () => {
  const block = (...lines: string[]) => ['block-beta', ...lines].join('\n')

  it('sums every space:N, and refuses past the bound', () => {
    expect(spacesPastBound(block(`  a space:${MAX_BLOCKS} b`))).toBe(false)
    expect(spacesPastBound(block(`  a space:${MAX_BLOCKS + 1} b`))).toBe(true)
    expect(spacesPastBound(block('  a space:100 b', '  space:100'))).toBe(false)
    expect(spacesPastBound(block('  a space:100 b', '  space:101'))).toBe(true)
    expect(spacesPastBound(block('  a ' + 'space:9 '.repeat(23) + 'b'))).toBe(true)
    expect(spacesPastBound(block('  a space:1000000 b'))).toBe(true)
  })

  it('counts an N of more than 6 digits as too many without reading it, leading zeros too', () => {
    expect(spacesPastBound(block('  a space:000200 b'))).toBe(false)
    expect(spacesPastBound(block('  a space:0000001 b'))).toBe(true)
    expect(spacesPastBound(block('  a space:' + '9'.repeat(400) + ' b'))).toBe(true)
  })

  it('reads a space:N that a directive inside it, or a dropped semicolon, joins', () => {
    for (const line of ['  a space:1%%{x}%%000 b', '  a spa%%{x}%%ce:1000 b', '  a space:%%{x}%%1000 b', '  a space:1%%{init: {"theme": "dark"}}%%000 b',
      '  a["style:#"] space:1;000 b', '  a["classDef:#"] space:1;000 b', '  a["style:#"] space:1;%%{x}%%000 b']) expect(spacesPastBound(block(line))).toBe(true)
    expect(spacesPastBound(block('  a space:1%%{x', '}%%000 b'))).toBe(true)
  })

  it('reads a block diagram whose word a directive splits, or that follows a directive, front matter or a comment', () => {
    expect(spacesPastBound('bl%%{x}%%ock-beta\n  a space:1000 b')).toBe(true)
    expect(spacesPastBound('%%{init: {"theme": "dark"}}%%block-beta\n  a space:1000 b')).toBe(true)
    expect(spacesPastBound('%%{init: {"theme": "dark"}}%%block-beta\n  a space:5 b')).toBe(false)
    expect(spacesPastBound('---\ntitle: x\n---\nblock-beta\n  a space:1000 b')).toBe(true)
    expect(spacesPastBound(block('%% a comment', '  a space:1000 b'))).toBe(true)
  })

  it('counts any case and a space:N in a label, so a block diagram whose label holds space:9999 is refused', () => {
    expect(spacesPastBound(block('  a SPACE:1000 b'))).toBe(true)
    expect(spacesPastBound(block('  a["space:9999"] b'))).toBe(true)
  })

  it('passes a diagram with no block in it, a label holding space:9999 included, and Mermaid\'s own block example', () => {
    expect(spacesPastBound('flowchart LR\n  A["space:9999"] --> B')).toBe(false)
    expect(spacesPastBound('%%{init: {"theme": "dark"}}%%\nflowchart LR\n  A --> B')).toBe(false)
    expect(spacesPastBound(block('columns 1', '  db(("DB"))', '  block:ID', '    A', '    B["A wide one in the middle"]', '    C', '  end', '  space', '  D',
      '  ID --> D', '  style B fill:#969,stroke:#333,stroke-width:4px', '  classDef front fill:#696,stroke:#333;', '  space:3'))).toBe(false)
  })

  it('counts a directive written straight after a letter, digit or colon as too many, in any diagram', () => {
    expect(spacesPastBound('flowchart LR\n  A%%{x}%% --> B')).toBe(true)
    expect(spacesPastBound('flowchart LR\n  A %%{x}%% --> B')).toBe(false)
  })
})
