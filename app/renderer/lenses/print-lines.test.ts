import { expect, it, vi } from 'vitest'
import type { CoreClient } from '../core'
import type { Opened } from '../../shared/protocol'
import { LensBudget } from './lens-budget'

vi.stubGlobal('window', { addEventListener() {}, typose: { mark() {} } }) // what raw.ts's imports touch as they load
const { printLines } = await import('./raw')

it('a print keeps its charge until its own release, whatever a copy or a cancelled print gives back meanwhile', async () => {
  const size = 200_000, view = { session: 1, surface: 1, id: 1, doc: 7, gen: 1 }
  let ledger = 0
  const core = { call: async (method: string, p: { bytes: number; count: number }) => {
    if (method === 'reserve') { ledger = p.bytes; return true }
    if (method === 'sourceLineRange') return { start: 0, end: size }
    if (method === 'sourceBytes') return new Uint8Array(p.count).fill(97)
    throw new Error(`unexpected ${method}`)
  } } as unknown as CoreClient
  const budget = new LensBudget(core, 1, 7, 1, 10, 10, 0, view)
  const opened = { doc: 7, gen: 1, view, encoding: 'utf-8', size } as Opened
  const print = () => printLines(core, opened, budget, 0, 60, 60, () => true, new AbortController().signal)
  const first = await print(), held = ledger
  expect(held).toBeGreaterThan(8 * size) // the source, its decoded text and the job's JSON
  await budget.reserveCopy(1, 1 << 20)
  expect(ledger).toBe(held + (1 << 20))
  await budget.reserveCopy(1, 0)
  expect(ledger, 'the copy gave back only its own').toBe(held)
  const second = await print() // asked for again while main still has the first one's document
  expect(ledger).toBe(10 + 2 * (held - 10))
  await first.release()
  expect(ledger, 'the first gave back only its own').toBe(held)
  await second.release()
  expect(ledger).toBe(10)
})
