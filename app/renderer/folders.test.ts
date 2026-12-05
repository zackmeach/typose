import { describe, expect, it } from 'vitest'
import { type FolderNode, type RootView, foldersCharge, nodePath, showable, skippedAfter, skippedLine } from './folders'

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

describe('the names a folder’s listing skipped', () => {
  it('says one name, or N names', () => {
    expect(skippedLine(1)).toBe("1 name Typose can't show is hidden")
    expect(skippedLine(2)).toBe("2 names Typose can't show are hidden")
    expect(skippedLine(1024)).toBe("1,024 names Typose can't show are hidden")
  })

  it('sums over the loaded pages, and a refresh starts again from its first page', () => {
    const folder: FolderNode = { id: '0', ref, name: 'project', kind: 'directory' }
    const first = { ...folder, skipped: skippedAfter(folder, { entries: [], cursor: '1', skipped: 2 }, false) }
    const second = { ...first, skipped: skippedAfter(first, { entries: [], skipped: 3 }, true) }
    expect(second.skipped).toBe(5)
    expect(skippedAfter(second, { entries: [], skipped: 1 }, false)).toBe(1)
    expect(skippedAfter(second, { entries: [] }, true)).toBe(5) // an older core's page counts none
    expect(skippedAfter(second, { entries: [] }, false)).toBe(0)
  })

  it('charges its line to the sidebar', () => {
    const shown = root('C:\\work\\project', { node: { id: '0', ref, name: 'project', kind: 'directory', skipped: 2 } })
    expect(foldersCharge([shown]) - foldersCharge([root('C:\\work\\project')])).toBe(128 * skippedLine(2).length)
  })
})
