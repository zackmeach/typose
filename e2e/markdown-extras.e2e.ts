import { type Page, expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { HOSTILE_HTML, HOSTILE_MERMAID, HOSTILE_TEX, MATH_BOMB, MATH_BOMB_3 } from '../app/renderer/math/hostile'
import { APP_DIR, FIXTURES, type Launched, type TestHooks, assertNetLog, debugStats, finish, fixture, launch, quiet, test, waitIndexed } from './app'
import { processMemory } from './memory'

/**
 * Until the returned stop: the worst eval round-trip from the test, the renderer's longest task, and the most a 25 ms
 * page timer ran late (GC pauses included). A round-trip also crosses the browser process and this test's own loop.
 */
async function responsiveness(win: Page): Promise<() => Promise<{ worstRoundTrip: number; longestTask: number; timerLate: number }>> {
  await win.waitForLoadState('domcontentloaded')
  await win.evaluate(() => {
    const w = window as unknown as { longTasks: number[]; timerLate: number }
    w.longTasks = []
    w.timerLate = 0
    new PerformanceObserver(list => { for (const entry of list.getEntries()) w.longTasks.push(entry.duration) }).observe({ type: 'longtask', buffered: true })
    let last = performance.now()
    setInterval(() => { const now = performance.now(); w.timerLate = Math.max(w.timerLate, now - last - 25); last = now }, 25)
  })
  let running = true, worstRoundTrip = 0
  const sampling = (async () => {
    while (running) {
      const start = Date.now()
      if (await win.evaluate(() => 0).catch(() => null) === null) return
      worstRoundTrip = Math.max(worstRoundTrip, Date.now() - start)
      await new Promise(done => setTimeout(done, 25))
    }
  })()
  return async () => {
    running = false
    await sampling
    const page = await win.evaluate(() => { const w = window as unknown as { longTasks: number[]; timerLate: number }; return { longestTask: Math.max(0, ...w.longTasks), timerLate: Math.round(w.timerLate) } })
    return { worstRoundTrip, ...page }
  }
}

/** Rendered's extras share: the lens's rendered reservation less what the build itself pays (renderedCharge). */
const extrasReserved = (win: Page) => win.evaluate(() => {
  const r = (window as unknown as { typoseTest: TestHooks }).typoseTest.client.rendered!()
  return r.reserved - ((6 << 20) + 128 * (r.units + r.noteUnits) + 16384 * r.nodes + 2 * r.htmlBytes)
})

/** Common TeX whose MathML carries attributes the print tree refuses (width, mathbackground, columnlines, style). */
const PRINT_FALLBACK_TEX = [String.raw`x \tag{1}`, String.raw`\rule{1em}{1em}`, String.raw`\begin{array}{|c|c|}\hline a & b \\ \hline\end{array}`, String.raw`\fcolorbox{red}{yellow}{x}`]

test('offline Markdown extras render securely and offscreen math/diagrams reach normalized print', async () => {
  const source = ['---', 'title: Markdown candidate', 'owner: Zack', 'tags: [alpha, beta]', '---', '# Markdown extras', '',
    '[Top](#markdown-extras) [Gone](#no-such-heading) [Risks](markdown-extras-risks.md) [[Team roster]]', '',
    '> [!NOTE]', '> A native callout.', '', '## Formatted code', '', '```typescript', 'const answer = 42', "const config = { key: 'value', list: [1, 2] }", '```', '',
    '$x^2 + y^2$', '', ...PRINT_FALLBACK_TEX.flatMap(tex => ['$$' + tex + '$$', '']), '```mermaid', 'flowchart LR', '  A[Source] --> B[Reader]', '```', '',
    '<iframe src="data:text/html,<script>top.location=\'https://example.invalid/\'</script>"></iframe>', '',
    ...Array.from({ length: 60 }, (_, index) => `Offscreen paragraph ${index}.\n`),
    '## Offscreen math', '', '$$\\frac{1}{2} + \\sqrt{x}$$', ''].join('\n')
  const file = fixture('markdown-extras.md', source)
  const netlog = join(FIXTURES, 'markdown-extras.netlog.json')
  const live = await launch({ file, netlog, hooks: true, env: { TYPOSE_TEST_PRINT: '1' } })
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await waitIndexed(live.win)
  await expect(live.win.locator('.md-properties')).toContainText('Markdown candidate')
  await expect(live.win.locator('.md-properties dd').filter({ hasText: 'alpha' })).toHaveText('[alpha, beta]')
  await expect(live.win.locator('.md-callout[data-tint="blue"]')).toContainText('A native callout.')
  await expect(live.win.locator('code[data-highlighted="1"]')).toContainText('const answer = 42', { timeout: 30_000 })
  // Every colored token stays readable on the code block in both themes, and a theme switch repaints without a re-tokenize.
  const tokens = () => live.win.evaluate(() => {
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map(v => Number(v) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return r * 0.2126 + g * 0.7152 + b * 0.0722
    }
    const code = document.querySelector('code[data-highlighted="1"]')!
    const background = luminance(getComputedStyle(code.closest('pre')!).backgroundColor)
    const colors = [...code.querySelectorAll('.tp-token')].filter(token => token.textContent!.trim()).map(token => getComputedStyle(token).color)
    const ratios = colors.map(color => { const l = luminance(color); return (Math.max(l, background) + 0.05) / (Math.min(l, background) + 0.05) })
    return { colors, min: Math.min(...ratios) }
  })
  const light = (on: boolean) => live.win.evaluate(on => {
    // What the settings controller applies for Typose Light.
    const root = document.documentElement, tokens = { canvas: '#f7f7f7', surface: '#ffffff', 'surface-raised': '#f0f0f2', border: '#dcdce0', text: '#202024', text2: '#64646d', accent: '#285ac9' }
    if (on) root.dataset.theme = 'light'; else delete root.dataset.theme
    for (const [key, value] of Object.entries(tokens)) {
      if (on) root.style.setProperty('--' + key, value)
      else root.style.removeProperty('--' + key)
    }
  }, on)
  await live.win.emulateMedia({ colorScheme: 'dark' }) // the System theme follows the OS; this baseline is the dark one
  await expect(live.win.locator('html')).toHaveAttribute('data-theme', 'dark')
  const dark = await tokens()
  expect(dark.colors.length).toBeGreaterThan(8)
  expect(dark.min).toBeGreaterThanOrEqual(3)
  await light(true)
  const lit = await tokens()
  expect(lit.min).toBeGreaterThanOrEqual(3)
  expect(lit.colors).not.toEqual(dark.colors)
  await light(false)
  expect((await tokens()).colors).toEqual(dark.colors)
  await expect(live.win.locator('.tp-math .katex')).toHaveCount(2 + PRINT_FALLBACK_TEX.length, { timeout: 30_000 })
  const frame = live.win.locator('.md-diagram iframe')
  await expect(frame).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  await expect(frame).toHaveAttribute('title', 'Mermaid diagram')
  expect(await live.win.locator('iframe').count()).toBe(1)
  expect(live.win.url()).toContain('typose://')
  await live.win.locator('.md-outline summary').click()
  await expect(live.win.getByRole('navigation', { name: 'Document outline' }).getByRole('button', { name: 'Offscreen math' })).toBeVisible()
  await live.win.locator('.md-outline summary').click()
  await (await live.app.browserWindow(live.win)).evaluate(w => {
    const state = globalThis as unknown as { richPrint?: { math: number; namespace: string | null; images: number; external: number; text: string } }
    const proto = Object.getPrototypeOf(w.webContents)
    const original = proto.printToPDF
    proto.printToPDF = async function (options: unknown) {
      state.richPrint = await this.executeJavaScript(`({math:document.querySelectorAll('math').length,namespace:document.querySelector('math')?.namespaceURI,images:document.images.length,external:document.querySelectorAll('[href],[src^="http"],iframe,script').length,text:document.body.textContent})`)
      return original.call(this, options)
    }
  })
  await (await live.app.browserWindow(live.win)).evaluate(w => w.webContents.send('command', 'print'))
  const sheet = live.win.getByRole('dialog', { name: 'Print markdown-extras.md' })
  await sheet.getByRole('radio', { name: 'All' }).check()
  await sheet.getByRole('button', { name: 'Continue to print…' }).click()
  await expect(live.win.getByRole('status').filter({ hasText: 'Print job sent' })).toBeVisible({ timeout: 60_000 })
  const { text, ...printed } = await live.app.evaluate(() => (globalThis as unknown as { richPrint: { text: string } }).richPrint)
  expect(printed).toEqual({ math: 2, namespace: 'http://www.w3.org/1998/Math/MathML', images: 1, external: 0 })
  // MathML the strict print tree refuses prints as that formula's TeX; the rest of the document still prints.
  for (const tex of PRINT_FALLBACK_TEX) expect(text).toContain(tex)
  const windows = await live.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  const refused = await live.win.evaluate(async () => {
    const api = (window as unknown as { typose: { printDocument(title: string, blocks: unknown[], pages: number, confirmed: boolean): Promise<{ kind: string }> } }).typose
    return Promise.all([
      { tag: 'annotation-xml', children: [{ tag: 'script', children: [{ text: 'alert(1)' }] }] },
      { tag: 'mi', attrs: { href: 'https://example.invalid/' }, children: [{ text: 'x' }] },
      { tag: 'mstyle', attrs: { style: 'background:url(https://example.invalid/)' } }
    ].map(math => api.printDocument('hostile MathML', [{ tag: 'math', math }], 1, false)))
  })
  expect(refused.map(result => result.kind)).toEqual(['refused', 'refused', 'refused'])
  expect(await live.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows)
  // A wiki link has nothing to resolve it; a missing heading or local file is known once following it fails.
  const link = (name: string) => live.win.getByRole('link', { name, exact: true })
  await expect(link('Team roster')).toHaveClass(/md-unresolved/)
  await expect(link('Team roster')).toHaveAttribute('title', "Typose doesn't follow wiki links yet")
  expect(await link('Team roster').evaluate(a => getComputedStyle(a).textDecorationStyle)).toBe('dashed')
  await link('Team roster').click()
  await expect(live.win.locator('.banner')).toHaveText("Typose doesn't follow wiki links yet")
  await link('Gone').click()
  await expect(link('Gone')).toHaveAttribute('title', 'Not found: #no-such-heading')
  await expect(link('Gone')).toHaveClass(/md-unresolved/)
  if (process.platform === 'win32') {
    await link('Risks').click()
    await expect(link('Risks')).toHaveAttribute('title', 'Not found: markdown-extras-risks.md', { timeout: 30_000 })
    await expect(link('Risks')).toHaveClass(/md-unresolved/)
  }
  await expect(link('Top')).not.toHaveClass(/md-unresolved/)
  expect(live.pageErrors).toEqual([])
  await finish(live)
  expect(assertNetLog(netlog)).toContain('PASS: no Chromium network-stack activity')
})

test('every hostile Mermaid diagram type and hostile TeX settle in script-less frames or source, with no request', async () => {
  const source = ['# Hostile', '', ...HOSTILE_MERMAID.flatMap(({ source }) => ['~~~~mermaid', source, '~~~~', '']),
    ...HOSTILE_TEX.slice(0, 8).flatMap(tex => ['$$' + tex + '$$', ''])].join('\n')
  const file = fixture('markdown-extras-hostile.md', source)
  const netlog = join(FIXTURES, 'markdown-extras-hostile.netlog.json')
  const live = await launch({ file, netlog, hooks: true })
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  // A diagram ends as a frame, its source with a problem marker, or its source with the budget note.
  const settled = () => live.win.evaluate(() => [...document.querySelectorAll('.md-diagram')]
    .filter(d => d.querySelector('iframe, .problem') || d.getAttribute('title')).length)
  await expect.poll(settled, { timeout: 180_000 }).toBe(HOSTILE_MERMAID.length)
  const frames = await live.win.evaluate(() => [...document.querySelectorAll('iframe')]
    .map(f => f.getAttribute('sandbox') === '' && !!f.closest('.md-diagram') && !!f.getAttribute('src')?.startsWith('data:text/html;')))
  expect(frames.length).toBeGreaterThan(0)
  expect(frames.every(Boolean)).toBe(true)
  expect(live.win.url()).toContain('typose://')
  expect(live.pageErrors).toEqual([])
  await finish(live)
  expect(assertNetLog(netlog)).toContain('PASS: no Chromium network-stack activity')
})

test('a diagram that never finishes drawing is stopped at its time or memory, its process ends, the window answers meanwhile, and the next diagram draws', async () => {
  // The test-hooks build's two draws that never end (mermaid/draw.ts): one spins, one keeps 160 MiB more each second.
  const holds = (out: string, name: string) => readdirSync(join(APP_DIR, out), { recursive: true, withFileTypes: true })
    .some(entry => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(name))
  for (const name of ['typose-test-draw-spin', 'typose-test-draw-grow']) {
    expect(holds('out-hooks', name), name).toBe(true) // the search works
    expect(holds('out', name), name).toBe(false)
  }
  const source = ['# Stops', '', ...['typose-test-draw-spin', 'typose-test-draw-grow', 'flowchart LR\n  A --> B'].flatMap(diagram => ['```mermaid', diagram, '```', ''])].join('\n')
  const netlog = join(FIXTURES, 'markdown-extras-stops.netlog.json')
  const live = await launch({ file: fixture('markdown-extras-stops.md', source), netlog, hooks: true })
  const stop = await responsiveness(live.win)
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  const diagrams = live.win.locator('.md-diagram')
  await expect(diagrams.nth(0).locator('.problem')).toHaveAttribute('title', 'Diagram source kept · stopped after 5 s', { timeout: 30_000 })
  await expect(diagrams.nth(1).locator('.problem')).toHaveAttribute('title', 'Diagram source kept · stopped at 512 MiB', { timeout: 30_000 })
  await expect(diagrams.nth(2).locator('iframe')).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  const { worstRoundTrip } = await stop()
  console.log(`stopped draws: worst eval round-trip ${worstRoundTrip} ms`)
  if (quiet('win32', 'linux')) expect(worstRoundTrip).toBeLessThan(1000) // see the math-bombs test
  // Each stop ended a process of its own, not the app window's, and that process is gone.
  const stops = await live.app.evaluate(() => (globalThis as unknown as { typoseDrawStops: { reason: string; pid: number }[] }).typoseDrawStops)
  expect(stops.map(({ reason }) => reason)).toEqual(['time', 'memory'])
  const appPid = await (await live.app.browserWindow(live.win)).evaluate(w => w.webContents.getOSProcessId())
  for (const { pid } of stops) {
    expect(pid).not.toBe(appPid)
    expect(() => process.kill(pid, 0)).toThrow()
  }
  expect(live.pageErrors).toEqual([])
  await finish(live)
  expect(assertNetLog(netlog)).toContain('PASS: no Chromium network-stack activity')
})

test('the drawing process is outside the memory budget: a diagram draws with less room than its 512 MiB, and Close card closes while one draws', async () => {
  // A file given at launch opens once the saved workspace is restored, and a split before that restore is undone by it.
  const live = await launch({ file: fixture('markdown-extras-outside.txt', 'A text file.\n'), hooks: true })
  const { win } = live
  await expect(win.locator('.card-name')).toHaveText('markdown-extras-outside.txt')
  await (await live.app.browserWindow(win)).evaluate(w => w.webContents.send('command', 'split-right'))
  const right = win.getByRole('region', { name: 'Reader card 2', exact: true })
  await expect(right).toHaveAttribute('data-focused', 'true')
  // Room for the view and each diagram's own charge, and less than the drawing process's 512 MiB stop.
  await debugStats(win, { limit: (await debugStats(win)).ledger.used + (480 << 20) })
  const source = ['# Outside the budget', '', ...['flowchart LR\n  A --> B', 'typose-test-draw-spin'].flatMap(diagram => ['```mermaid', diagram, '```', ''])].join('\n')
  await (await live.app.browserWindow(win)).evaluate((w, path) => w.webContents.send('open-path', path), fixture('markdown-extras-outside.md', source))
  const diagrams = right.locator('.md-diagram')
  // A refused charge keeps the source and says so in the block's title; a refused draw, in its problem marker's.
  await expect.poll(() => diagrams.nth(0).evaluate(d => d.querySelector('iframe[sandbox=""]') ? 'frame'
    : d.querySelector('.problem')?.getAttribute('title') ?? d.getAttribute('title') ?? 'waiting'), { timeout: 30_000 }).toBe('frame')
  // The second draws next and spins until its 5 s stop. Meanwhile, room for what Close card charges: the card's
  // retirement joins the workspace bank's peak, and the bank holds three times its peak (workspace-budget.ts). Measured,
  // the sum below leaves about 66 MiB to spare, not the 1 MiB it adds.
  await expect(diagrams.nth(1).locator('pre.diagram-source')).toBeAttached()
  const { view, bank } = await win.evaluate(() => {
    const hooks = (window as unknown as { typoseTest: TestHooks }).typoseTest
    return { view: hooks.client.rendered!(), bank: hooks.app.workspace()! }
  })
  const retirement = Math.max(view.totalReserved, view.rawReserved + Math.max(view.retiredReserved, 2 * view.reserved))
  await debugStats(win, { limit: (await debugStats(win)).ledger.used + 3 * (bank.peakBytes + retirement) - bank.held + (1 << 20) })
  await right.getByRole('button', { name: 'Close card', exact: true }).click()
  await expect(right).toHaveCount(0)
  await expect(win.getByRole('region', { name: 'Reader card 1', exact: true }).getByRole('tab', { name: 'markdown-extras-outside.md', exact: true })).toHaveCount(1)
  expect(live.pageErrors).toEqual([])
  await finish(live)
})

test('diagrams with a group that contains itself keep their source and say why, and the diagrams after them render', async () => {
  const pair = (head: string) => [head, '  subgraph A', '    B', '  end', '  subgraph B', '    A', '  end', '  C --> T', '  A --> T']
  const source = ['# Nested groups', '', ...[
    pair('flowchart TD'),
    pair('flowchart-elk TD'),
    ['flowchart LR', '  subgraph A', '    B', '  end', '  subgraph B', '    C', '  end', '  subgraph C', '    A', '  end', '  X --> T', '  A --> T'],
    ['erDiagram', '  subgraph A', '    B', '  end', '  subgraph B', '    A', '  end', '  C ||--o{ T : x', '  A ||--o{ T : y'],
    ['stateDiagram-v2', '  state A {', '    B', '  }', '  state B {', '    A', '  }', '  C --> T', '  A --> T'],
    ['stateDiagram-v2', '  state A {', '    state B {', '      state A {', '        x', '      }', '    }', '  }', '  C --> x', '  A --> x'],
    ['%%{init: {"class": {"hierarchicalNamespaces": false}}}%%', 'classDiagram', '  class Q'],
    ['classDiagram', '  namespace A {', '    namespace B {', '      class A', '    }', '  }', '  class C', '  class T', '  C --> T', '  A --> T'],
    ['%%{init: {"class": {"hierarchicalNamespaces": false}}}%%', 'classDiagram', '  namespace A.B {', '    class A', '  }', '  class C', '  class T', '  C --> T', '  A --> T'],
    ['stateDiagram-v2', '  state A {', '    state B {', '      x --> y', '    }', '  }', '  [*] --> A', '  A --> z'],
    ['flowchart TD', '  subgraph A', '    subgraph B', '      x', '    end', '  end', '  y --> x', '  B --> x']
  ].flatMap(lines => ['```mermaid', ...lines, '```', ''])].join('\n')
  const live = await launch({ file: fixture('markdown-extras-groups.md', source), hooks: true })
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  // The lens runs two workers, but renderDiagram runs one diagram at a time, in order, so the last two diagrams' frames
  // mean every diagram before them has settled.
  await expect(live.win.locator('.md-diagram iframe')).toHaveCount(4, { timeout: 60_000 })
  const diagrams = live.win.locator('.md-diagram')
  await expect(diagrams).toHaveCount(11)
  for (const i of [6, 8, 9, 10]) await expect(diagrams.nth(i).locator('iframe')).toHaveAttribute('sandbox', '')
  for (const i of [0, 1, 2, 3, 4, 5, 7]) {
    await expect(diagrams.nth(i).locator('.problem')).toHaveAttribute('title', 'Diagram source kept · a group in it contains itself')
    await expect(diagrams.nth(i).locator('pre.diagram-source')).toContainText(i < 4 ? 'subgraph A' : i === 7 ? 'namespace A {' : 'state A {')
  }
  expect(await live.win.evaluate(() => document.querySelectorAll('iframe').length)).toBe(4)
  expect(live.pageErrors).toEqual([])
  await finish(live)
})

test('a block diagram of more than 200 blocks and one nested 11 deep draw, and the diagram after them draws', async () => {
  const nested = (depth: number) => ['block-beta', ...Array.from({ length: depth }, (_, i) => `${'  '.repeat(i + 1)}block:g${i}`),
    `${'  '.repeat(depth + 1)}x`, ...Array.from({ length: depth }, (_, i) => `${'  '.repeat(depth - i)}end`)]
  // A `space:N` is N blocks, so the first is 201.
  const source = ['# Block diagrams', '', ...[['block-beta', '  columns 3', '  a space:199 b'], nested(11), ['flowchart LR', '  A --> B']]
    .flatMap(lines => ['```mermaid', ...lines, '```', ''])].join('\n')
  const live = await launch({ file: fixture('markdown-extras-blocks.md', source), hooks: true })
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  const diagrams = live.win.locator('.md-diagram')
  await expect(diagrams).toHaveCount(3)
  for (const i of [0, 1, 2]) await expect(diagrams.nth(i).locator('iframe')).toHaveAttribute('sandbox', '', { timeout: 30_000 })
  await expect(live.win.locator('.md-diagram .problem')).toHaveCount(0)
  expect(live.pageErrors).toEqual([])
  await finish(live)
})

test('math bombs, oversized formulas and hostile sanitizer input stay bounded and keep the reader responsive', async () => {
  const cell = (i: number) => String.raw`\frac{a_${i}}{b_${i}}`
  const matrix = (n: number) => String.raw`\begin{pmatrix}` + Array.from({ length: n }, () => Array.from({ length: n }, (_, i) => cell(i)).join(' & ')).join(String.raw`\\`) + String.raw`\end{pmatrix}`
  const source = ['# Bounded math', '', '$$' + MATH_BOMB + '$$', '', '$$' + MATH_BOMB_3 + '$$', '', '$$' + matrix(10) + '$$', '', '$$' + matrix(12) + '$$', '',
    ...HOSTILE_TEX.flatMap(tex => ['$$' + tex + '$$', '']), '> [!constructor]', '> Not a callout.', ''].join('\n')
  const file = fixture('markdown-extras-bounded-math.md', source)
  const netlog = join(FIXTURES, 'markdown-extras-bounded-math.netlog.json')
  const live = await launch({ file, netlog, hooks: true })
  const stop = await responsiveness(live.win)
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  // Every formula ends rendered, or as its source with the reason in its tooltip. (The 100,001-character nesting
  // fixture is over the 64 KiB block bound, so the core makes it a note, not a formula.)
  await expect.poll(() => live.win.evaluate(() => [...document.querySelectorAll('.tp-math')]
    .filter(m => !m.querySelector('.katex, .problem') && !m.getAttribute('title')).length), { timeout: 60_000 }).toBe(0)
  const { worstRoundTrip, longestTask, timerLate } = await stop()
  const titles = await live.win.evaluate(() => [...document.querySelectorAll('.tp-math')].map(m => m.getAttribute('title')))
  expect(titles.slice(0, 4)).toEqual(['Math source kept · Macro definitions are not rendered', 'Math source kept · Macro definitions are not rendered', null, 'Math source kept · Math output exceeds 8192 elements'])
  await expect(live.win.locator('.tp-math').nth(2).locator('.katex')).toHaveCount(1)
  expect(await live.win.evaluate(() => document.querySelectorAll('*').length)).toBeLessThan(40_000)
  console.log(`bounded math: worst eval round-trip ${worstRoundTrip} ms, longest renderer task ${Math.round(longestTask)} ms, page timer late ${timerLate} ms`)
  // A hosted Windows runner misses the 1 s round trip now and then: 1,410 ms here (run 44015528956) and 1,257 ms in the
  // dense-highlighting test below (job 132909605032); each passed on its retry. A hosted Linux runner did too: 3,508 ms
  // (run 46259585739), with the renderer's longest task at 106 ms.
  if (quiet('win32', 'linux')) expect(worstRoundTrip).toBeLessThan(1000)
  // The cap keeps a formula's insert near 250 ms on a quiet machine (app/renderer/math/limits.ts). Hosted macOS and
  // Windows runners don't: across 35 runs the longest task reached 273 ms and the timer 298 ms late, where hosted Linux
  // stayed within 147 and 206 ms in 31.
  if (quiet('darwin', 'win32')) {
    expect(longestTask).toBeLessThan(250)
    expect(timerLate).toBeLessThan(250)
  }
  // An Object.prototype key is not a callout kind.
  expect(await live.win.locator('.md-callout').count()).toBe(0)
  // The math sanitizer, alone, on HTML a KaTeX bug could emit: nothing that loads, links, runs or styles survives.
  const leaks = await live.win.evaluate(corpus => {
    const sanitize = (window as unknown as { typoseSanitizeMath: (html: string) => string }).typoseSanitizeMath
    return corpus.flatMap(html => {
      const t = document.createElement('template')
      t.innerHTML = sanitize(html)
      return [...t.content.querySelectorAll('*')].flatMap(el => [
        ...(['script', 'iframe', 'object', 'embed', 'style', 'foreignobject', 'image', 'use', 'form'].includes(el.localName) ? [`<${el.localName}>`] : []),
        ...[...el.attributes].filter(a => a.name.startsWith('on') || /example\.invalid|javascript:/i.test(a.value) || (a.name === 'style' && /url\(|@import/i.test(a.value)))
          .map(a => `${el.localName}[${a.name}]`)
      ])
    })
  }, HOSTILE_HTML)
  expect(leaks).toEqual([])
  expect(live.pageErrors).toEqual([])
  await finish(live)
  expect(assertNetLog(netlog)).toContain('PASS: no Chromium network-stack activity')
})

test('dense highlighting pays for its spans before inserting them, and never stalls the reader', async () => {
  const json = (seed: number) => {
    const lines = ['[']
    for (let i = 0, length = 2; length < 31_000; i++) {
      const line = `  {"id": ${seed * 1000 + i}, "ok": true, "n": null, "v": [1, 2.5, -3], "s": "x${i}", "k": {"a": "b"}},`
      lines.push(line)
      length += line.length + 1
    }
    return [...lines, '  {}', ']'].join('\n')
  }
  const blocks = Array.from({ length: 8 }, (_, i) => json(i))
  const markdown = (language: string, ts: string) => ['# Dense', '', ...blocks.flatMap(block => ['```' + language, block, '```', '']),
    '```' + ts, Array(3).fill('a'.repeat(9990)).join('\n'), '```', ''].join('\n')
  const measure = async (name: string, source: string, highlighted: number) => {
    const live = await launch({ file: fixture(name, source), hooks: true, controlledAccessibility: process.env.A11Y_OFF === '1' })
    const stop = await responsiveness(live.win)
    await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
    await expect(live.win.locator('code[data-highlighted="1"]')).toHaveCount(highlighted, { timeout: 60_000 })
    await live.win.waitForTimeout(2000) // the TS block's watchdog, or its plain result
    const timing = await stop()
    const spans = await live.win.locator('.tp-token').count()
    const memory = (await processMemory(live.app)).find(p => p.type === 'Tab')!.private ?? 0
    expect(live.pageErrors).toEqual([])
    const result = { ...timing, spans, memory, extras: await extrasReserved(live.win) }
    await finish(live)
    return result
  }
  const plain = await measure('markdown-extras-dense-plain.md', markdown('text', 'text'), 0)
  expect(plain.extras).toBe(0) // unlabeled blocks pay nothing
  const lit = await measure('markdown-extras-dense.md', markdown('json', 'ts'), 8)
  const grew = lit.memory - plain.memory
  console.log(`dense highlighting: ${lit.spans} spans, renderer private +${(grew / 2 ** 20).toFixed(1)} MiB against ${(lit.extras / 2 ** 20).toFixed(1)} MiB reserved; ` +
    `worst eval round-trip ${lit.worstRoundTrip} ms, longest renderer task ${Math.round(lit.longestTask)} ms, page timer late ${lit.timerLate} ms`)
  expect(lit.spans).toBe(8 * 2000) // the span cap; each block's rest stays plain text
  expect(grew).toBeLessThan(lit.extras)
  if (quiet('win32')) expect(lit.worstRoundTrip).toBeLessThan(1000) // see the math-bombs test
  expect(lit.longestTask).toBeLessThan(250)
  // On hosted macOS the page timer is late by more than any task explains: up to 104 ms in tries where no task reached
  // 50 ms. Across 14 macOS runs it was 42–208 ms late in 15 passing tries, and 287 and 267 ms in two failing ones
  // (runs 42924396443 and 43460904211), whose longest tasks were 134 and 93 ms. Hosted Linux stayed within 120 ms in
  // 18 runs, and Windows within 109 in 17.
  if (quiet('darwin')) expect(lit.timerLate).toBeLessThan(250)
})

test('blocks that cannot highlight pay nothing, so a formula after a thousand of them still renders', async () => {
  const source = ['# Shell', '', ...Array.from({ length: 1000 }, (_, i) => ['```sh', `echo ${i}`, '```', '']).flat(), '$$x^2$$', ''].join('\n')
  const live = await launch({ file: fixture('markdown-extras-sh.md', source), hooks: true, env: { TYPOSE_TEST_BUDGET: String(1 << 30) } })
  await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
  await expect(live.win.locator('.tp-math .katex')).toHaveCount(1, { timeout: 60_000 })
  expect(await extrasReserved(live.win)).toBeLessThan(4 << 20)
  expect(live.pageErrors).toEqual([])
})

/** The renderer's private bytes after a forced GC, so garbage from settled jobs doesn't count as kept. */
async function keptPrivate(live: Launched): Promise<number> {
  const cdp = await live.win.context().newCDPSession(live.win)
  await cdp.send('HeapProfiler.collectGarbage')
  await live.win.waitForTimeout(2000)
  return (await processMemory(live.app)).find(p => p.type === 'Tab')!.private ?? 0
}

test('two thousand small formulas, or two thousand one-line code blocks, all render within a 2 GiB budget', async () => {
  test.setTimeout(300_000)
  const paragraphs = (item: (i: number) => string) => Array.from({ length: 20 }, (_, p) => Array.from({ length: 100 }, (_, i) => item(p * 100 + i)).join(' ')).join('\n\n')
  const blocks = (language: string) => Array.from({ length: 2000 }, (_, i) => '```' + language + `\nconst value${i} = { id: ${i}, name: 'item' }\n` + '```').join('\n\n')
  const cases = [
    { name: 'formulas', plain: paragraphs(i => `x_${i}`), lit: paragraphs(i => `$x_${i}$`), done: '.tp-math .katex' },
    { name: 'code blocks', plain: blocks('text'), lit: blocks('ts'), done: 'code[data-highlighted="1"]' }
  ]
  for (const { name, plain, lit, done } of cases) {
    const measure = async (variant: string, source: string, count: number) => {
      const file = fixture(`markdown-extras-2000-${name.replace(' ', '-')}-${variant}.md`, '# Many\n\n' + source + '\n')
      const live = await launch({ file, hooks: true, env: { TYPOSE_TEST_BUDGET: String(2 ** 31) } })
      await expect(live.win.locator('.md-scroller')).toHaveAttribute('data-ready', '1', { timeout: 60_000 })
      await expect(live.win.locator(done)).toHaveCount(count, { timeout: 120_000 })
      expect(await live.win.locator('.tp-math[title], code[title]').count()).toBe(0) // nothing refused or stopped
      expect(live.pageErrors).toEqual([])
      const result = { kept: await keptPrivate(live), extras: await extrasReserved(live.win) }
      await finish(live)
      return result
    }
    const before = await measure('plain', plain, 0)
    const after = await measure('lit', lit, 2000)
    const grew = after.kept - before.kept
    console.log(`2,000 ${name}: ${(after.extras / 2 ** 20).toFixed(1)} MiB reserved against renderer private +${(grew / 2 ** 20).toFixed(1)} MiB`)
    expect(grew).toBeLessThan(after.extras)
  }
})

test('the Outline moves the column only as far as its rail needs: not at all on a wide card, against the rail at 936 px, and so at another reading width', async () => {
  // Long enough to scroll at either width, so the scrollbar doesn't come or go between them.
  const source = Array.from({ length: 6 }, (_, i) => `## Section ${i + 1}\n\n${'Words in a paragraph. '.repeat(80)}\n`).join('\n')
  const live = await launch({ file: fixture('outline-column.md', source) })
  const scroller = live.win.locator('.md-scroller'), summary = live.win.locator('.md-outline summary')
  await expect(scroller).toHaveAttribute('data-ready', '1', { timeout: 30_000 })
  await expect(summary).toBeAttached()
  /** The scroller's inner width set to `width`, as a card that wide gives it. The card needn't fit the screen. */
  const width = (inner: number) => scroller.evaluate((el: HTMLElement, inner) => { el.style.width = `${inner + el.offsetWidth - el.clientWidth}px` }, inner)
  /** The column's left edge and the gap to its right, in the scroller. */
  const column = () => scroller.evaluate(el => {
    const box = el.getBoundingClientRect(), col = el.querySelector('.md-column')!.getBoundingClientRect()
    return { left: Math.round(col.left - box.left), gap: Math.round(box.left + el.clientWidth - col.right) }
  })
  /** The reading width in px: so many ch of whichever font the app started with, its own or, after a slow start, the system's. */
  const reading = () => scroller.evaluate(el => Number.parseFloat(getComputedStyle(el.querySelector('.md-column')!).maxWidth))
  const toggle = () => summary.evaluate(el => (el as HTMLElement).click())
  await width(1400)
  await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBe(1400)
  const centred = await column()
  await toggle()
  await expect(scroller).toHaveAttribute('data-outline-column', '1')
  expect((await column()).left).toBe(centred.left)
  expect(centred.gap).toBeGreaterThanOrEqual(232)
  // At 936 px the column and the rail share the card: the column sits against the rail.
  await width(936)
  await expect.poll(async () => (await column()).gap).toBe(232)
  await expect(scroller).toHaveAttribute('data-outline-column', '1')
  // At another reading width the same holds, and the rail takes its column once the card holds that column and the rail.
  const at70 = await reading()
  await live.win.getByRole('slider', { name: 'Width' }).fill('100')
  expect(Math.abs(await reading() - at70 * 100 / 70)).toBeLessThan(1)
  await toggle()
  await width(2000)
  await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBe(2000)
  const wide = await column()
  await toggle()
  await expect(scroller).toHaveAttribute('data-outline-column', '1')
  expect((await column()).left).toBe(wide.left)
  expect(wide.gap).toBeGreaterThanOrEqual(232)
  const fits = Math.floor(await reading() + 232)
  await width(fits)
  await expect.poll(async () => (await column()).gap).toBe(232)
  await expect(scroller).toHaveAttribute('data-outline-column', '1')
  await width(fits - 1)
  await expect(scroller).toHaveAttribute('data-outline-column', '0')
  expect(live.pageErrors).toEqual([])
  await finish(live)
})
