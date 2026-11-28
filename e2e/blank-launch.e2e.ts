import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { launch, test } from './app'

test('a launch judged blank is logged, closed and launched again, leaving one app', async () => {
  const lines: string[] = []
  const log = console.log
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); log(...a) }
  let l
  try {
    l = await launch({ treatFirstAsBlank: true })
  } finally {
    console.log = log
  }
  await expect(l.win.getByRole('button', { name: /^Open file…/ })).toBeVisible()
  const blank = lines.filter((s) => s.startsWith('e2e blank launch:'))
  expect(blank).toHaveLength(1)
  expect(blank[0]).toMatch(/attempt 1 of 3, pid \d+, url typose:\/\/app\/.*, main process performance: /)
  const first = Number(/pid (\d+)/.exec(blank[0])![1])
  expect(first).not.toBe(l.pid)
  expect(() => process.kill(first, 0)).toThrow() // the blank app is gone
  expect(existsSync(test.info().outputPath(`${first}-lifecycle.jsonl`))).toBe(true)
})
