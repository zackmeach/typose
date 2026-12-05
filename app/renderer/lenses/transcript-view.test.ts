import { expect, it } from 'vitest'
import type { StructuredInfo, TranscriptInfo } from '../../shared/protocol'
import { redraws, toolPath } from './transcript-view'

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

it("a tool call's path is a link by its text alone: absolute in this system's form, as written, naming a sidebar file", () => {
  for (const path of ['C:\\work\\repo\\src\\a.ts', 'c:/work/a.md', 'C:\\work\\.\\a%20b.TXT', 'D:\\x\\notes.Markdown'])
    expect(toolPath(path, true), path).toBe(true)
  for (const path of ['/work/a.md', 'work\\a.md', '~\\a.md', 'C:a.md', '\\\\host\\share\\a.md', '//host/share/a.md', '\\\\.\\pipe\\a.md',
    'C:\\work\\..\\a.md', 'C:\\work\\a.md:12', 'C:\\work\\a.exe', 'C:\\work\\a.md\\', 'C:\\work\\a?.md', 'C:\\work\\a\t.md',
    'C:\\work\\dir.\\a.md', 'C:\\work\\NUL.md', 'C:\\work\\com1.txt', 'file:///C:/work/a.md'])
    expect(toolPath(path, true), path).toBe(false)
  expect(toolPath('/home/z/work/a.md', false)).toBe(true)
  for (const path of ['C:\\work\\a.jsonc', 'C:\\work\\run.NDJSON']) expect(toolPath(path, true), path).toBe(true)
  for (const path of ['C:\\work\\a.md', 'C:/work/a.md', '//host/share/a.md', '/home/z/../a.md', '/home/z/a\\b.md', '~/a.md', 'home/a.md'])
    expect(toolPath(path, false), path).toBe(false)
})

it("a tool call's path holding a control, format, separator or default-ignorable character stays text", () => {
  for (const code of [0x0085, 0x00ad, 0x034f, 0x061c, 0x200b, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2060, 0x2069, 0xfeff]) {
    const mark = String.fromCharCode(code)
    expect(toolPath(`C:\\work\\rev${mark}txt.md`, true), code.toString(16)).toBe(false)
    expect(toolPath(`/home/z/rev${mark}txt.md`, false), code.toString(16)).toBe(false)
  }
  expect(toolPath('C:\\work\\revtxt.md', true)).toBe(true)
})
