// The slow-close rule on synthetic diagnostics: each case is the smallest change that fails if the rule breaks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slowCloseNote } from './linger-verdict.mjs'

const mild = { pid: 7, quit: { code: 0, ago: 14_800 }, waiting: false, late: false, tree: [{ pid: 7 }], exited: true, summary: 'details in linger-7.txt' }

test('the mild form on CI and macOS is recorded, with the summary', () => {
  assert.match(slowCloseNote(mild, 'darwin', true), /^pid 7 .*recorded, not failed.*details in linger-7\.txt/)
  assert.ok(slowCloseNote({ ...mild, tree: [] }, 'darwin', true)) // the pid itself already unlisted
})

test('the mild form off CI, or on win32 or linux, still fails', () => {
  assert.equal(slowCloseNote(mild, 'darwin', false), null)
  assert.equal(slowCloseNote(mild, 'win32', true), null)
  assert.equal(slowCloseNote(mild, 'linux', true), null)
})

test('each hard condition fails on CI and macOS', () => {
  for (const hard of [
    { exited: false },
    { tree: [{ pid: 7 }, { pid: 8 }] },
    { tree: null },
    { waiting: true },
    { late: true },
    { quit: null },
    { quit: { code: 1, ago: 14_800 } },
    { quit: { code: null, ago: 14_800 } }
  ]) {
    assert.equal(slowCloseNote({ ...mild, ...hard }, 'darwin', true), null, JSON.stringify(hard))
  }
})
