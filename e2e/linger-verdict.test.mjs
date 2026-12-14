// The slow-close rule on synthetic diagnostics: each case is the smallest change that fails if the rule breaks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leftBehind, slowCloseNote } from './linger-verdict.mjs'

const mild = { pid: 7, quit: { code: 0, ago: 14_800 }, waiting: false, late: false, tree: [{ pid: 7 }], exit: { code: 0, signal: null }, summary: 'details in linger-7.txt' }

test('the mild form on CI is recorded, with the summary', () => {
  assert.match(slowCloseNote(mild, true), /^pid 7 .*recorded, not failed.*details in linger-7\.txt/)
  assert.ok(slowCloseNote({ ...mild, tree: [] }, true)) // the pid itself already unlisted
})

test('the mild form off CI still fails', () => {
  assert.equal(slowCloseNote(mild, false), null)
})

test('each hard condition fails on CI', () => {
  for (const hard of [
    { exit: null },
    { exit: { code: null, signal: 'SIGSEGV' } },
    { exit: { code: 1, signal: null } },
    { exit: { code: 0, signal: 'SIGTERM' } },
    { tree: [{ pid: 7 }, { pid: 8 }] },
    { tree: [{ pid: 8 }, { pid: 9 }] },
    { quit: { code: '0', ago: 14_800 } },
    { tree: null },
    { waiting: true },
    { late: true },
    { quit: null },
    { quit: { code: 1, ago: 14_800 } },
    { quit: { code: null, ago: 14_800 } }
  ]) {
    assert.equal(slowCloseNote({ ...mild, ...hard }, true), null, JSON.stringify(hard))
  }
})

test('what a process that ended left behind: an orphan by its pid, a child by its parent, never the pid itself', () => {
  const was = [{ pid: 7, ppid: 1 }, { pid: 8, ppid: 7 }, { pid: 9, ppid: 7 }]
  assert.deepEqual(leftBehind(was, [{ pid: 8, ppid: 1 }, { pid: 20, ppid: 1 }], 7), [{ pid: 8, ppid: 1 }]) // reparented
  assert.deepEqual(leftBehind(was, [{ pid: 30, ppid: 7 }, { pid: 31, ppid: 30 }, { pid: 20, ppid: 1 }], 7).map((p) => p.pid), [30, 31]) // born after the diagnostic
  assert.deepEqual(leftBehind(was, [{ pid: 7, ppid: 1 }, { pid: 20, ppid: 1 }], 7), []) // all gone; the pid itself, reused or not, doesn't count
  assert.equal(leftBehind(null, [], 7), null)
  assert.equal(leftBehind(was, null, 7), null)
})

test('the default, the only path settleLinger uses, follows CI', () => {
  assert.equal(slowCloseNote(mild) !== null, Boolean(process.env.CI))
})
