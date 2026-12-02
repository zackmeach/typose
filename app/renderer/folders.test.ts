import { describe, expect, it } from 'vitest'
import { type RootView, nodePath, showable } from './folders'

const ref = { session: 1, root: '1', node: '0' }
const root = (path: string, more: Partial<RootView> = {}): RootView =>
  ({ id: '1', path, ref, node: { id: '0', ref, name: 'project', kind: 'directory' }, ...more })

describe('a root’s own menu', () => {
  it('offers Show in Explorer only for a root the core holds that isn’t a whole drive', () => {
    expect(showable(root('C:\\work\\project'))).toBe(true)
    expect(showable(root('D:\\a'))).toBe(true)
    for (const path of ['C:\\', 'd:\\', 'Z:/', 'C:']) expect(showable(root(path)), path).toBe(false)
    expect(showable(root('C:\\work\\gone', { unavailable: true }))).toBe(false)
    expect(showable(root('\\\\example.invalid\\share', { unavailable: true, network: true }))).toBe(false)
  })

  it('copies a root’s own path as held: a whole drive keeps its backslash', () => {
    expect(nodePath(root('C:\\'), '0')).toBe('C:\\')
    expect(nodePath(root('C:\\work\\project'), '0')).toBe('C:\\work\\project')
    expect(nodePath(root('C:\\', { node: { id: '0', ref, name: 'C:', kind: 'directory', children: [{ id: '4', ref, name: 'docs', kind: 'directory' }] } }), '4')).toBe('C:\\docs')
  })
})
