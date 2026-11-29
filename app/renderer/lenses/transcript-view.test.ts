import { expect, it } from 'vitest'
import type { StructuredInfo, TranscriptInfo } from '../../shared/protocol'
import { redraws } from './transcript-view'

const transcript = (revision: number, ready = true): TranscriptInfo => ({ adapter: 'claude-code-v1', mode: 'messages', confidence: 1, ready, messages: 3,
  events: 0, branches: 0, sidechains: 0, calls: 0, matchedResults: 0, unmatchedResults: 0, revision, stale: false })
const info = (revision: number, failed = 0, ready = true): StructuredInfo => ({ ref: { session: 1, doc: 1, gen: 1, revision: 1 }, format: 'jsonl',
  status: 'ready', done: true, problems: [], failed, transcript: transcript(revision, ready) })

it('Z95: a shown page is drawn again for a new order or a new count of failed lines, and for nothing else', () => {
  const drawn = { revision: 2, failed: 1 }
  expect(redraws(drawn, info(2, 1)), 'the same order: the counts moved, nothing it shows').toBe(false)
  expect(redraws(drawn, info(3, 1)), 'a re-finish').toBe(true)
  expect(redraws(drawn, info(2, 2)), 'a failed line appended').toBe(true)
  expect(redraws(drawn, info(3, 1, false)), 'an order not ready: the page stays').toBe(false)
  expect(redraws(drawn, { ...info(3), transcript: undefined }), 'no transcript now').toBe(false)
  expect(redraws(undefined, info(3)), 'no page drawn yet').toBe(false)
})
