import { describe, expect, it } from 'vitest'
import { subgraphsContainEachOther } from './diagram'

const sg = (id: string, ...nodes: string[]) => ({ id, nodes })

describe('subgraphsContainEachOther', () => {
  it('finds two subgraphs that list each other', () => {
    expect(subgraphsContainEachOther([sg('A', 'B'), sg('B', 'A')])).toBe(true)
  })

  it('finds a cycle through three subgraphs', () => {
    expect(subgraphsContainEachOther([sg('A', 'B', 'x'), sg('B', 'C'), sg('C', 'A')])).toBe(true)
  })

  it('finds a cycle reachable only from a later subgraph', () => {
    expect(subgraphsContainEachOther([sg('top', 'x'), sg('P', 'Q'), sg('Q', 'R'), sg('R', 'Q')])).toBe(true)
  })

  it('finds a subgraph that lists itself', () => {
    expect(subgraphsContainEachOther([sg('A', 'x', 'A')])).toBe(true)
  })

  it('finds a cycle split across two entries for one id', () => {
    expect(subgraphsContainEachOther([sg('A', 'x'), sg('B', 'A'), sg('A', 'B')])).toBe(true)
  })

  it('passes deep nesting without a cycle', () => {
    expect(subgraphsContainEachOther([sg('D', 'x', 'y'), sg('C', 'D'), sg('B', 'C', 'z'), sg('A', 'B')])).toBe(false)
  })

  it('passes a subgraph reached by two paths', () => {
    expect(subgraphsContainEachOther([sg('A', 'B', 'C'), sg('B', 'D'), sg('C', 'D'), sg('D', 'x')])).toBe(false)
  })

  it('passes no subgraphs, and subgraphs that list only nodes', () => {
    expect(subgraphsContainEachOther([])).toBe(false)
    expect(subgraphsContainEachOther([sg('A', 'x'), sg('B', 'x', 'y')])).toBe(false)
  })

  it('returns on 10,000 subgraphs in a chain, with and without a closing link', () => {
    const chain = Array.from({ length: 10_000 }, (_, i) => sg(`s${i}`, `s${i + 1}`))
    expect(subgraphsContainEachOther(chain)).toBe(false)
    expect(subgraphsContainEachOther([...chain.slice(0, -1), sg('s9999', 's0')])).toBe(true)
  })
})
