import { expect, it } from 'vitest'
import type { CoreClient } from './core'
import type { RootView } from './folders'
import { type QuickIndex, indexRoot } from './workspace-search'

it("says how many names Typose can't show the walk left out", async () => {
  const ref = { root: 'r', session: 1, node: 'n' }
  const pages = [{ entries: [{ ref, name: 'a.md', kind: 'file' }], cursor: 'next', skipped: 2 }, { entries: [], skipped: 1 }]
  const core = { call: async (method: string) => method === 'listFolder' ? pages.shift() : undefined } as unknown as CoreClient
  const root = { id: 'r', ref, path: 'C:/docs', node: { id: 'n', ref, name: 'docs', kind: 'directory' } } as RootView
  let last: QuickIndex | undefined
  await indexRoot(core, root, false, [], (result) => { last = result }, new AbortController().signal)
  expect(last?.state).toBe("docs · 1 files · 3 names Typose can't show are left out")
})
