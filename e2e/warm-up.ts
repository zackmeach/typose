// Playwright's globalSetup. A hosted Linux job's first app launch can be slow to paint: its window showed 5 s after its
// page loaded, and an appended line's rows took about 5 s where later launches take 1 to 2 s (runs 46209445958 and
// 46213431113, each lost by the shard's first test at a 5 s expectation; dispatched run 46215350550). One launch before
// any test takes that cost, whichever test comes first. Linux only; a warm-up that fails is logged and the tests run.
import { _electron as electron } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export default async function warmUp(): Promise<void> {
  if (process.platform !== 'linux') return
  const main = resolve(__dirname, '../app/out-hooks/main/index.js')
  if (!existsSync(main)) return
  const userData = mkdtempSync(join(tmpdir(), 'typose-e2e-warm-'))
  const started = Date.now()
  try {
    const app = await electron.launch({ args: [main, `--user-data-dir=${userData}`] })
    try {
      await app.firstWindow()
      // Main shows the window once the page has painted; give a launch that never does 30 s.
      const shown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false)
      while (!(await shown()) && Date.now() - started < 30_000) await new Promise((tick) => setTimeout(tick, 100))
      console.log(`e2e warm-up: the first launch ${(await shown()) ? 'showed its window' : 'had not shown its window'} after ${Date.now() - started} ms`)
    } finally {
      await app.close()
    }
  } catch (e) {
    console.log(`e2e warm-up failed, the tests run anyway: ${String(e)}`)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}
