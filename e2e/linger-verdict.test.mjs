// The slow-close rule on synthetic diagnostics: each case is the smallest change that fails if the rule breaks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slowCloseNote } from './linger-verdict.mjs'

const mild = { pid: 7, quit: { code: 0, ago: 14_800 }, waiting: false, late: false, tree: [{ pid: 7 }], exit: { code: 0, signal: null }, summary: 'details in linger-7.txt' }

const handler = { pid: 8, line: '8 7 36s C:\\app\\electron.exe --type=crashpad-handler --user-data-dir=C:\\profile' }

test('the mild form on CI on macOS and on Windows is recorded, with the summary', () => {
  assert.match(slowCloseNote(mild, 'darwin', true), /^pid 7 .*recorded, not failed.*details in linger-7\.txt/)
  assert.ok(slowCloseNote(mild, 'win32', true))
  assert.ok(slowCloseNote({ ...mild, tree: [] }, 'darwin', true)) // the pid itself already unlisted
  assert.ok(slowCloseNote({ ...mild, tree: [{ pid: 7 }, handler] }, 'win32', true)) // its crash handler, still its child while it ends
})

test('the mild form off CI, or on linux, still fails', () => {
  assert.equal(slowCloseNote(mild, 'darwin', false), null)
  assert.equal(slowCloseNote(mild, 'win32', false), null)
  assert.equal(slowCloseNote(mild, 'linux', true), null)
})

test('each hard condition fails on CI on macOS and on Windows', () => {
  for (const hard of [
    { tree: [{ pid: 7 }, handler, { pid: 9, line: '9 7 36s C:\\app\\electron.exe --type=gpu-process' }] },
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
    for (const platform of ['darwin', 'win32']) assert.equal(slowCloseNote({ ...mild, ...hard }, platform, true), null, `${platform} ${JSON.stringify(hard)}`)
  }
})

test('the defaults, the only path settleLinger uses, follow this system', () => {
  assert.equal(slowCloseNote(mild) !== null, Boolean(process.env.CI) && ['darwin', 'win32'].includes(process.platform))
})
