// Live tail (Z95, brief §7.9 "File still being written"): when a card asks the core to follow its file, and what the
// answer changes.
import { expect, it, vi } from 'vitest'
import type { Opened, ViewRef } from '../shared/protocol'
import type { Card } from './card'
import { CoreCallError, type CoreClient } from './core'
import { followed, follower, follows } from './follow'

type OpenCard = Extract<Card, { kind: 'open' }>
const opened = (over: Partial<Opened> = {}): Opened => ({ doc: 1, gen: 1, format: 'text', size: 10, encoding: 'UTF-8', lines: 2,
  indexed: true, blank: false, firstPage: { items: [] }, reserved: 0, ...over })
const card = (over: Partial<OpenCard> = {}): OpenCard => ({ kind: 'open', path: 'C:\\logs\\run.log', opened: opened(), lines: 2,
  bytes: 10, indexed: true, lens: 'raw', ...over })
const VIEW: ViewRef = { session: 1, surface: 1, id: 1, doc: 1, gen: 1 }

it('asks about Raw, Rows, Table or Transcript once the first index is done, unless frozen, empty, or stopped for memory (that is Retry’s); Grid, Tree and Rendered are asked too, and Retry asks for them as well', () => {
  expect(follows(card())).toBe(true)
  expect(follows(card({ lens: undefined }))).toBe(true)
  expect(follows(card({ indexed: false, indexedOnce: true })), 'a continuation runs').toBe(true)
  expect(follows(card({ indexed: false })), 'the first index runs').toBe(false)
  expect(follows(card({ frozen: 'changed on disk' }))).toBe(false)
  expect(follows(card({ opened: opened({ blank: true, size: 0 }) }))).toBe(false)
  for (const lens of ['rows', 'table', 'transcript'] as const) expect(follows(card({ lens })), lens).toBe(true)
  for (const lens of ['rendered', 'grid', 'tree'] as const) {
    expect(follows(card({ lens })), lens).toBe(true)
    expect(follows(card({ lens, indexed: false })), lens + ', the first index running').toBe(false)
    expect(follows(card({ lens, frozen: 'changed on disk' })), lens + ', frozen').toBe(false)
    expect(follows(card({ lens, cantFollow: true })), lens + ', stopped for memory').toBe(false)
    expect(follows(card({ lens, cantFollow: true }), true), lens + ': Retry asks, or the poll stops for good').toBe(true)
    expect(follows(card({ lens }), true), lens).toBe(false)
  }
  expect(follows(card({ cantFollow: true }))).toBe(false)
  expect(follows(card({ cantFollow: true }), true)).toBe(true)
  expect(follows(card(), true), 'Retry only answers the memory banner').toBe(false)
  expect(follows({ kind: 'opening', path: 'a', slow: false })).toBe(false)
})

it('an answer changes the card only when it says something new', () => {
  const c = card()
  expect(followed(c, { size: 10 }), 'the file did not grow').toBe(c)
  expect(followed(c, { size: 25 })).toMatchObject({ size: 25, opened: c.opened })
  expect(followed({ ...c, size: 25 }, { size: 20 }), 'never smaller').toMatchObject({ size: 25 })
  expect(followed(c, { memory: true })).toMatchObject({ cantFollow: true })
  expect(followed({ ...c, cantFollow: true }, { size: 10 }).cantFollow, 'a refresh that succeeds clears it').toBeUndefined()
  expect(followed(c, { frozen: 'changed on disk (chunk 0)' })).toMatchObject({ frozen: 'changed on disk (chunk 0)' })
})

/** A tick, or 20 ms: one that would wait on a refresh nobody answers mustn't hang the test. */
const briefly = (tick: Promise<void>) => Promise.race([tick, new Promise((resolve) => setTimeout(resolve, 20))])

function setup(shown: { card: Card; view?: ViewRef; visible: boolean }, network = false) {
  const answers: { resolve(size: number): void; reject(e: Error): void }[] = []
  const call = vi.fn((method: string) => method === 'networkPath' ? Promise.resolve(network)
    : new Promise((resolve, reject) => answers.push({ resolve: size => resolve({ size }), reject })))
  const told = vi.fn()
  const tick = follower({ call } as unknown as Pick<CoreClient, 'call'>, () => shown, told)
  const refreshes = () => call.mock.calls.filter(([method]) => method === 'refresh')
  return { call, told, tick, answers, refreshes }
}

it('a tick asks once at a time, only while the window is visible, through the live view of the card it shows', async () => {
  const shown: { card: Card; view?: ViewRef; visible: boolean } = { card: card(), view: VIEW, visible: false }
  const { tick, told, answers, refreshes, call } = setup(shown)
  await tick()
  expect(call).not.toHaveBeenCalled()
  shown.visible = true
  shown.view = undefined
  await tick()
  shown.view = { ...VIEW, doc: 2 }
  await tick()
  shown.view = { ...VIEW, gen: 2 }
  await tick()
  expect(call).not.toHaveBeenCalled()
  shown.view = VIEW
  const first = tick()
  await vi.waitFor(() => expect(refreshes()).toEqual([['refresh', { view: VIEW }]]))
  await briefly(tick())
  expect(refreshes()).toHaveLength(1) // one in flight: this one asks nothing
  answers[0].resolve(14)
  await first
  expect(told).toHaveBeenLastCalledWith(shown.card.kind === 'open' && shown.card.opened, { size: 14 })
  const second = tick()
  await vi.waitFor(() => expect(refreshes()).toHaveLength(2))
  answers[1].reject(new CoreCallError('Memory', 'the memory budget cannot hold it'))
  await second
  expect(told).toHaveBeenLastCalledWith(expect.anything(), { memory: true })
  const third = tick()
  await vi.waitFor(() => expect(refreshes()).toHaveLength(3))
  answers[2].reject(new CoreCallError('Frozen', 'changed on disk (chunk 0)'))
  await third
  expect(told).toHaveBeenLastCalledWith(expect.anything(), { frozen: 'changed on disk (chunk 0)' })
  const fourth = tick()
  await vi.waitFor(() => expect(refreshes()).toHaveLength(4))
  answers[3].reject(new CoreCallError('Cancelled', 'the refresh was cancelled'))
  await fourth
  expect(told).toHaveBeenCalledTimes(3) // a cancelled one says nothing; the next tick asks again
  expect(call.mock.calls.filter(([method]) => method === 'networkPath')).toEqual([['networkPath', { path: 'C:\\logs\\run.log' }]])
})

it('never asks for a file on a network share, a frozen card, or a tab that is not shown; Retry asks with retry', async () => {
  const share = setup({ card: card(), view: VIEW, visible: true }, true)
  await briefly(share.tick())
  await briefly(share.tick())
  expect(share.refreshes()).toEqual([])
  expect(share.call).toHaveBeenCalledTimes(1) // networkPath, once for the document
  const frozen = setup({ card: card({ frozen: 'changed on disk' }), view: VIEW, visible: true })
  await frozen.tick()
  expect(frozen.call).not.toHaveBeenCalled()
  const loading = setup({ card: { kind: 'opening', path: 'C:\\logs\\run.log', slow: false }, view: VIEW, visible: true })
  await loading.tick()
  expect(loading.call).not.toHaveBeenCalled()
  const stopped = setup({ card: card({ cantFollow: true }), view: VIEW, visible: true })
  await stopped.tick()
  expect(stopped.call).not.toHaveBeenCalled()
  const retried = stopped.tick(true)
  await vi.waitFor(() => expect(stopped.refreshes()).toEqual([['refresh', { view: VIEW, retry: true }]]))
  stopped.answers[0].resolve(10)
  await retried
  expect(stopped.told).toHaveBeenCalledWith(expect.anything(), { size: 10 })
})

it('Retry asks for a file on a network share, which the poll never does', async () => {
  const share = setup({ card: card({ cantFollow: true }), view: VIEW, visible: true }, true)
  const retried = share.tick(true)
  await vi.waitFor(() => expect(share.refreshes()).toEqual([['refresh', { view: VIEW, retry: true }]]))
  share.answers[0].resolve(10)
  await retried
  expect(share.told).toHaveBeenCalledWith(expect.anything(), { size: 10 })
})

it('Z95: a card showing Grid, Tree or Rendered is asked the same way, so its size can say the file grew, and the lens is told nothing', async () => {
  for (const lens of ['grid', 'tree', 'rendered'] as const) {
    const shown = { card: card({ lens }), view: VIEW, visible: true }
    const { tick, answers, refreshes, told } = setup(shown)
    const asked = tick()
    await vi.waitFor(() => expect(refreshes(), lens).toEqual([['refresh', { view: VIEW }]]))
    answers[0].resolve(40)
    await asked
    expect(told, lens).toHaveBeenCalledWith(expect.anything(), { size: 40 })
    const grown = followed(shown.card as OpenCard, { size: 40 })
    expect(grown, lens).toMatchObject({ size: 40, opened: shown.card.kind === 'open' && shown.card.opened })
    expect(grown, lens + ': the snapshot is untouched').not.toHaveProperty('builtAt')
  }
})
