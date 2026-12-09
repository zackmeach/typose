import { MAX_CLIPBOARD_BYTES, MAX_PNG_BYTES, MAX_PRINT_BYTES, MAX_PRINT_PAGES, type Limits, type MdBuild, type MdItem, type Opened } from '../../shared/protocol'
import { type CoreClient, CoreCallError, testHooks } from '../core'
import { renderedCharge } from './rendered-charge'
import { viewportCap } from './raw'
import type { LensBudget } from './lens-budget'
import { RenderedImages } from './images'
import type { LocalGesture } from '../reader-window'
import { RenderedFind } from './rendered-find'
import { markdownRichPrintNodes } from './markdown-rich-print'
import { PRINT_LINES_PER_PAGE, type PrintPayload, type PrintPlan } from '../print'
import { utf8ByteLength } from './grid-interactions'
import { copySourceSpan } from './source-copy'
import { SourceCopyQueue } from './source-copy-queue'
import { renderedSelection } from './rendered-selection'
import { type MenuItem, MAX_DIAGRAM_PIXELS, diagramPixels, diagramPng, diagramSvg, openMenu } from './rendered-menu'
import { markdownExtras, parsedText } from './markdown-extras'
import { iconElement } from '../icons'
import { onReadingWidth, widthSlider } from '../reading-width'
import '../markdown-extras.css'

export { renderedCharge } from './rendered-charge'

/** The save the last Save press opened, in any Rendered lens. Main keeps one (save-image.ts): a save a later press
 *  replaced ends without drawing or sending, and without a notice, so the later one goes through. */
let latestSave: string | undefined

/** How a held save or image copy ends when its lens was disposed before its turn: nothing reserved, nothing said. */
const DROPPED = new Error('dropped')

/** What shows behind a diagram's frame on screen. Mermaid's page has no color scheme of its own, so under the app's dark
 *  one Chromium backs the frame with the light canvas, white; otherwise the frame is clear over its block. */
function backgroundBehind(frame: Element): string {
  if (getComputedStyle(frame).colorScheme.includes('dark')) return '#ffffff'
  for (let node: Element | null = frame; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor
    if (color && color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color)) return color
  }
  return '#ffffff'
}

/** A link with nothing to open: a dashed grey underline (markdown-extras.css), and the target in its tooltip. */
function unresolved(a: HTMLElement, target: string): void {
  a.classList.add('md-unresolved')
  a.title = `Not found: ${target}`
}

const WIKI_LINKS = "Typose doesn't follow wiki links yet"
const HEADING_JUMP = "Typose doesn't jump to a heading in another file yet"

export interface RenderedOptions {
  /** Where to put the view, as a source line (the lens switch, Reload). */
  atLine?: number
  /** A page came back `Frozen`. Rendered keeps what it has; App raises the banner. */
  onFrozen(why: string): void
  notice(message: string): void
  /** The note under an oversized block: show its source in Raw at this line. */
  onShowRaw(line: number): void
  /** Opens through this source document's local capability; false leaves the reader in place. */
  onOpenLocal?(target: string, path: string, gesture: LocalGesture): Promise<boolean>
  /** A link to a program or script, or to another file Typose doesn't open, by its `data-href`: never opened, only shown
   *  where it is, in the hand-off sheet (Z79). */
  onExecutable?(href: string, path: string): void
  budget?: LensBudget
  /** Z95: the length the build was made from, once a Refresh made it; `opened.size` until then. Copy all ends there. */
  size?: number
}

/**
 * Rendered (brief §5.2) for one Markdown build. Every block is mounted; Chromium skips offscreen work
 * (`content-visibility`), and the blocks stay in the accessibility tree (plan §2.2, Z72). The core already sanitized
 * the HTML. This lens never parses Markdown. Link destinations are resolved by the core; browser navigation stays off.
 */
export class RenderedLens {
  readonly element: HTMLElement
  readonly find: RenderedFind
  private readonly scroller: HTMLElement
  private readonly column: HTMLElement
  private readonly images: RenderedImages
  private flight: AbortController | undefined
  /** The next block to ask for. A page ends where the 256 KiB cap stops it, so that start isn't known ahead of the answer. */
  private cursor = 0
  private readonly blocks: number
  private scheduled = false
  private stopped = false
  /** Set by `dispose`; a held job that hasn't started by then ends there (`transient`). */
  private disposed = false
  private paused = false
  /** Set once the reader scrolls, or presses a key, or points: a late page doesn't move them. */
  private moved = false
  private atLine: number | undefined
  /** The source line last seen at the top, while the view was on screen. */
  private shown: number
  /** A newer placement supersedes one still aligning. */
  private placeGen = 0
  private interaction = 0
  private linkGeneration = 0
  private focusJump = false
  private readonly reserved: number
  private indexed: boolean
  private totalLines: number
  private copyAll = false
  private readonly copies = new SourceCopyQueue(token => window.typose.cancelClipboardWrite(token))
  private copyStatus: HTMLDivElement
  private readonly outline: HTMLElement
  private readonly outlineNav: HTMLElement
  private extras = Promise.resolve()
  private readonly outlineResize: ResizeObserver
  private readonly slider = widthSlider()
  private readonly offWidth: () => void
  private closeMenu: ((restore: boolean) => void) | undefined

  constructor(
    host: HTMLElement,
    private readonly core: CoreClient,
    private readonly opened: Opened,
    build: MdBuild,
    private readonly limits: Limits,
    private readonly options: RenderedOptions
  ) {
    this.blocks = build.blocks
    this.indexed = opened.indexed
    this.totalLines = opened.lines
    this.reserved = renderedCharge(build)
    this.atLine = options.atLine
    this.shown = options.atLine ?? 0
    this.scroller = document.createElement('div')
    this.scroller.className = 'md-scroller md-in'
    this.scroller.tabIndex = 0
    this.scroller.setAttribute('aria-label', 'Rendered')
    this.column = document.createElement('div')
    this.column.className = 'md-column'
    const outline = document.createElement('details')
    outline.className = 'md-outline'
    const summary = document.createElement('summary')
    summary.textContent = 'Outline'
    this.outlineNav = document.createElement('nav')
    this.outlineNav.setAttribute('aria-label', 'Document outline')
    outline.append(summary, this.outlineNav)
    outline.hidden = true
    this.outline = outline
    // The rail takes its own column once the card holds the column's width and the rail's 232px: 936px at the default
    // 70ch, wider or narrower with the reading width.
    const outlineLayout = () => {
      this.scroller.dataset.outlineColumn = outline.open && this.scroller.clientWidth >= Math.floor(Number.parseFloat(getComputedStyle(this.column).maxWidth) + 232) ? '1' : '0'
    }
    outline.addEventListener('toggle', outlineLayout)
    this.outlineResize = new ResizeObserver(outlineLayout)
    this.outlineResize.observe(this.scroller)
    this.offWidth = onReadingWidth(outlineLayout)
    this.copyStatus = Object.assign(document.createElement('div'), { className: 'md-copy-status' })
    this.copyStatus.setAttribute('role', 'status')
    const corner = Object.assign(document.createElement('div'), { className: 'lens-corner' })
    corner.append(this.slider.element, outline)
    this.scroller.append(corner, this.column, this.copyStatus)
    host.append(this.scroller)
    this.element = this.scroller
    this.find = new RenderedFind(this.scroller, this.column, () => this.cursor >= this.blocks, options.budget, opened.gen)
    this.images = new RenderedImages(this.scroller, core, opened, options.budget, options.onFrozen)
    this.images.focusable = true
    this.scroller.addEventListener('contextmenu', this.onMenu)
    this.scroller.addEventListener('keydown', event => { if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') this.onMenu(event) })
    // Every link click, including one a key fires. `href="#"` would otherwise jump. Capture, so it runs first.
    this.scroller.addEventListener('click', this.onLink, true)
    this.scroller.addEventListener('auxclick', this.onLink, true)
    this.scroller.addEventListener('dragstart', this.onLink, true)
    for (const type of ['wheel', 'keydown', 'pointerdown'] as const)
      this.scroller.addEventListener(type, () => {
        this.interaction++
        this.moved = true
        this.atLine = undefined
        this.focusJump = false
      }, { passive: true })
    this.scroller.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'a' && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault()
        this.copyAll = true
        this.copies.cancel()
        this.copyStatus.textContent = 'All source text selected · press Ctrl+C to copy'
      } else if (!['Control', 'Meta', 'Shift', 'Alt'].includes(event.key) && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c')) {
        this.copyAll = false
        this.copies.cancel()
      }
    }, { capture: true })
    for (const type of ['pointerdown', 'wheel'] as const) this.scroller.addEventListener(type, () => { this.copyAll = false; this.copies.cancel() }, { passive: true })
    // Remember the top line while the view is on screen. Unmount hides the panel first, and every block's box is then
    // empty, so reading geometry in dispose would report the last block.
    this.scroller.addEventListener('scroll', () => this.remember(), { passive: true })
    if (__TEST_HOOKS__)
      testHooks.rendered = () => ({
        units: build.units,
        htmlBytes: build.htmlBytes,
        nodes: build.nodes,
        noteUnits: build.noteUnits,
        reserved: this.options.budget?.snapshot().rendered ?? this.reserved,
        rawReserved: this.options.budget?.snapshot().raw ?? 0,
        retiredReserved: this.options.budget?.snapshot().retired ?? 0,
        totalReserved: this.options.budget?.snapshot().total ?? this.reserved,
        blocks: this.blocks,
        appended: this.column.childElementCount,
        copyAll: this.copyAll
      })
    this.schedule()
  }

  /** The source line at the top of the view, or the one it was asked to open at until the view has moved. */
  topLine(): number {
    this.remember()
    return this.atLine !== undefined ? this.atLine : this.shown
  }

  /** The block at the top of the scroller. A hidden scroller has no boxes; the last remembered line stands. */
  private remember(): void {
    if (this.scroller.getClientRects().length === 0 || this.scroller.closest('[hidden]')) return
    const edge = this.scroller.getBoundingClientRect().top
    for (const child of this.column.children) {
      const block = child as HTMLElement
      if (block.getBoundingClientRect().bottom > edge + 1) {
        this.shown = Number(block.dataset.line)
        let current: HTMLElement | undefined
        for (const entry of this.outlineNav.children) {
          entry.removeAttribute('aria-current')
          if (Number((entry as HTMLElement).dataset.line) <= this.shown) current = entry as HTMLElement
        }
        current?.setAttribute('aria-current', 'location')
        return
      }
    }
  }

  readerMoved(): boolean {
    return this.moved
  }

  /** The next open still reserves Raw's viewport (plan C1): Rendered isn't on screen for that open. */
  floorBytes(): number {
    return viewportCap(this.limits, this.scroller.clientHeight)
  }

  focus(): void {
    this.scroller.focus()
  }

  /** Go to a one-based source line; the build's progressive page pump will reach distant blocks. */
  goTo(lineNumber: number): void {
    if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || this.stopped || this.paused) return
    this.atLine = lineNumber - 1
    this.moved = false
    this.focusJump = true
    delete this.scroller.dataset.ready
    this.settle()
    this.schedule()
  }

  /** Ctrl+A then Copy returns the original source; a partial visual selection needs per-run native maps. */
  async copy(): Promise<boolean> {
    this.copies.cancel()
    const token = window.typose.beginClipboardWrite()
    if (!token) { this.copyStatus.textContent = 'Copy unavailable · use the reader Copy command'; return false }
    const all = this.copyAll, size = this.options.size ?? this.opened.size
    const selection = all ? { start: 0, end: size } : renderedSelection(this.column, window.getSelection())
    if (!selection) { window.typose.cancelClipboardWrite(token); this.copyStatus.textContent = 'Copy refused · select mapped source text or press Ctrl+A'; return false }
    const { start, end } = selection
    const view = this.opened.view, owner = this.options.budget, generation = this.opened.gen
    if (!view || !owner || size > MAX_CLIPBOARD_BYTES) {
      window.typose.cancelClipboardWrite(token)
      this.copyStatus.textContent = 'Copy refused · source is unavailable or exceeds the 16 MiB limit'
      return false
    }
    const valid = () => {
      if (this.stopped || this.paused || this.copyAll !== all || !owner.current(generation)) return false
      if (all) return true
      const selected = renderedSelection(this.column, window.getSelection())
      return selected?.start === start && selected?.end === end
    }
    // Said as it queues, as it may wait behind a drawing or a print, and again as it starts: the queue starts it only
    // once the copy it cancelled has released its share, and that one may have said "Copy cancelled" since.
    this.copyStatus.textContent = 'Preparing source copy…'
    return this.copies.run(token, async (current, signal) => {
      this.copyStatus.textContent = 'Preparing source copy…'
      try {
        const copied = await copySourceSpan({
          valid: () => current() && valid(),
          reserve: bytes => owner.reserveCopy(generation, bytes),
          read: (start, count, signal) => this.core.call('sourceBytes', { view, start, count }, signal),
          verify: signal => this.core.call('sourceVerify', { view, start, end }, signal),
          confirm: async bytes => window.confirm(`Copy ${new Intl.NumberFormat('en').format(bytes)} bytes to the clipboard?`),
          write: text => window.typose.writeClipboardText(text, token),
          cancelWrite: () => window.typose.cancelClipboardWrite(token),
          status: message => { this.copyStatus.textContent = message }
        }, start, end, this.opened.encoding, signal)
        if (copied) this.copyStatus.textContent = 'Copied source text'
        else if (signal.aborted) this.copyStatus.textContent = 'Copy cancelled'
        return copied
      } catch (error) {
        if (!signal.aborted) this.copyStatus.textContent = error instanceof Error ? `Copy failed · ${error.message}` : 'Copy failed'
        return false
      }
    }, async () => { await owner.reserveCopy(generation, 0) }, () => { this.copyStatus.textContent = 'Copy cancelled' })
  }

  printPlan(): PrintPlan {
    const pages = Math.ceil(this.totalLines / PRINT_LINES_PER_PAGE)
    return { unit: 'line', total: this.totalLines, current: this.topLine(), indexed: this.indexed, totalPages: pages,
      allFits: this.indexed && pages <= MAX_PRINT_PAGES && this.opened.size <= MAX_PRINT_BYTES }
  }

  /** Print holds the copy share from its first reservation to its `release`, as one job in the copy queue: it waits for
   *  a copy, a drawing or a print before it, and one after it waits for its release. */
  printRange(start: number, end: number, signal: AbortSignal): Promise<PrintPayload> {
    return this.copies.holdUntilReleased(() => this.buildPrint(start, end, signal))
  }

  private async buildPrint(start: number, end: number, signal: AbortSignal): Promise<PrintPayload> {
    const generation = this.opened.gen
    const current = () => !signal.aborted && !this.stopped && !this.paused && this.indexed && this.options.budget?.current(generation) !== false
    if (!current() || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > this.totalLines)
      throw new Error('The Markdown print range is no longer available')
    const owner = this.options.budget
    if (!owner || !await owner.reserveCopy(generation, 512 << 10)) throw new Error('Print is unavailable · the memory budget is full')
    const blocks: import('../../shared/protocol').PrintNode[] = []
    let jsonBytes = 0, cursor = 0, visited = 0
    let retained = true
    try {
      while (cursor < this.blocks && current()) {
        const page = await this.core.call('page', { doc: this.opened.doc, lens: 'rendered', gen: generation, start: cursor, count: 64 }, signal)
        if (!current() || !('items' in page) || !page.items.length) break
        const items = page.items as MdItem[]
        const last = items.at(-1)!
        if (last.block < cursor) throw new Error('The Markdown print index returned an invalid block')
        cursor = last.block + 1
        for (const item of items) {
          if (item.line >= end || item.line + item.lines <= start) continue
          if (!await owner.reserveCopy(generation, (512 << 10) + jsonBytes * 4 + item.html.length * 8 + visited * 64))
            throw new Error('Print is unavailable · the memory budget is full')
          let richCharge = 0
          const rendered = await markdownRichPrintNodes(item.html, item.note, current, async bytes => {
            richCharge += bytes
            return owner.reserveCopy(generation, richCharge + (512 << 10) + jsonBytes * 4 + item.html.length * 8 + visited * 64)
          }, bytes => owner.growTransit(generation, bytes))
          const chunkBytes = utf8ByteLength(JSON.stringify(rendered))
          jsonBytes += chunkBytes
          visited += rendered.length
          if (jsonBytes > MAX_PRINT_BYTES || visited > 100_000 || !await owner.reserveCopy(generation, (512 << 10) + jsonBytes * 4 + visited * 64))
            throw new Error('The selected Markdown range exceeds the bounded print budget')
          blocks.push(...rendered)
        }
      }
      if (!current()) throw new Error('The Markdown print job was cancelled or the source changed')
      if (!blocks.length) blocks.push({ tag: 'p', children: [{ text: 'No rendered blocks in this range.' }] })
      const serializedBytes = utf8ByteLength(JSON.stringify(blocks))
      if (serializedBytes > MAX_PRINT_BYTES || !await owner.reserveCopy(generation, (512 << 10) + jsonBytes * 4 + serializedBytes * 2 + visited * 64))
        throw new Error('The selected Markdown range exceeds the bounded print budget')
      retained = false
      let released = false
      return {
        blocks, pages: Math.ceil((end - start) / PRINT_LINES_PER_PAGE),
        verify: async checkSignal => {
          if (checkSignal.aborted || !current() || !this.opened.view) return false
          const range = await this.core.call('sourceLineRange', { view: this.opened.view, startLine: start, count: end - start }, checkSignal)
          return !checkSignal.aborted && current() && await this.core.call('sourceVerify', { view: this.opened.view, start: range.start, end: range.end }, checkSignal)
        },
        release: async () => { if (released) return; released = true; await owner.reserveCopy(generation, 0) }
      }
    } finally {
      if (retained) await owner.reserveCopy(generation, 0)
    }
  }

  /** The line index is Raw's. Rendered's lines come from the build. */
  setLineCount(lines: number): void {
    this.totalLines = Math.max(this.totalLines, lines)
  }

  indexDone(): void {
    this.indexed = true
  }

  /** A freeze keeps what's shown (plan §2.2). Pages of the build don't read the file, so they may finish. */
  freeze(): void {
    /* the build is one verified read */
  }

  /** Raw yields its cache reservation. Rendered's was taken before this lens mounted, and it doesn't resize it. */
  yieldReservation(): void {
    /* held for the whole build */
  }

  resumeReservation(): void {
    /* nothing was yielded */
  }

  /** Keep this generation's DOM, but stop paging and alignment while Raw is on screen. */
  pause(): void {
    this.closeMenu?.(false)
    this.find.close()
    this.remember()
    this.paused = true
    this.images.pause()
    this.linkGeneration++
    this.focusJump = false
    this.placeGen++
    this.flight?.abort()
    this.scroller.remove()
  }

  /** A lens switch reuses the same tree and aligns it to Raw's source line. */
  resume(host: HTMLElement, atLine?: number): void {
    host.append(this.scroller)
    this.paused = false
    this.images.resume()
    this.moved = false
    this.atLine = atLine
    delete this.scroller.dataset.ready
    this.settle()
    this.schedule()
  }

  /** `release` is Raw's. Closing the document releases the reservation; a lens switch must not zero it first. */
  dispose(_release = true): void {
    this.closeMenu?.(false)
    this.disposed = true
    this.copies.cancel()
    this.find.destroy()
    this.stopped = true
    this.images.dispose()
    this.outlineResize.disconnect()
    this.offWidth()
    this.slider.dispose()
    this.placeGen++
    this.flight?.abort()
    this.scroller.removeEventListener('click', this.onLink, true)
    this.scroller.removeEventListener('auxclick', this.onLink, true)
    this.scroller.removeEventListener('dragstart', this.onLink, true)
    this.scroller.remove()
    this.column.replaceChildren()
    if (__TEST_HOOKS__) testHooks.rendered = null
  }

  private onLink = (e: Event): void => {
    const t = e.target
    if (!(t instanceof Element)) return
    const a = t.closest('a')
    if (!a || !this.scroller.contains(a)) return
    e.preventDefault()
    if (e.type === 'click' && (!(e instanceof MouseEvent) || e.button === 0)) void this.follow(a, {
      mode: e instanceof MouseEvent && (e.ctrlKey || e.metaKey) ? 'tab' : e instanceof MouseEvent && e.shiftKey ? 'side' : 'peek', trigger: a
    })
  }

  /** Rendered's right-click menu (brief §5.2), on a shown image, a drawn diagram or a formula; anywhere else there is
   *  none. Shift+F10 and the Menu key open it on the focused image or diagram. */
  private onMenu = (event: MouseEvent | KeyboardEvent): void => {
    const at = event.target instanceof Element ? event.target : null
    const image = at?.closest('.tp-img'), shown = image ? this.images.shown(image) : undefined
    const diagram = shown ? null : at?.closest<HTMLElement>('.md-diagram'), frame = diagram?.querySelector('iframe')
    const formula = shown || frame ? null : at?.closest<HTMLElement>('.tp-math')
    const element = shown?.image ?? (frame ? diagram : formula)
    if (!element || this.stopped || this.paused) return
    event.preventDefault()
    const [label, items] = shown ? ['Image actions', this.imageItems(shown)] : frame ? ['Diagram actions', this.diagramItems(diagram!, frame)] : ['Formula actions', this.formulaItems(formula!)]
    const box = element.getBoundingClientRect()
    const [x, y] = event instanceof MouseEvent ? [event.clientX, event.clientY] : [box.left + 8, box.top + 8]
    this.closeMenu?.(false)
    this.closeMenu = openMenu(this.scroller.parentElement!, label, items, x, y, formula ? this.scroller : element, () => { this.closeMenu = undefined })
  }

  private imageItems({ image, blob, src, alt }: { image: HTMLImageElement; blob: Blob; src?: string; alt: string }): MenuItem[] {
    // The file saved is a PNG, whatever the source's format: the name suggested is the source's stem, or the alt text.
    let stem = src?.split(/[\\/]/).pop() ?? ''
    try { stem = decodeURIComponent(stem) } catch { /* kept as written */ }
    const name = src === undefined ? alt : stem.replace(/\.[^.]*$/, '')
    return [
      // Transient: the PNG's bytes, and the bitmap the clipboard decodes them to, 4 bytes a pixel.
      { label: 'Copy image', gesture: 'copy', run: () => this.copyImage(blob.size + 4 * image.naturalWidth * image.naturalHeight, async () => blob) },
      ...src === undefined ? [] : [{ label: 'Copy path', gesture: 'handoff' as const, run: () => void this.copyPath(src) }],
      // Transient: the bytes for main, and their message.
      { label: 'Save image as…', gesture: 'handoff', run: () => void this.savePng(2 * blob.size, async () => blob, name) }
    ]
  }

  private diagramItems(diagram: HTMLElement, frame: HTMLIFrameElement): MenuItem[] {
    const drawn = diagramSvg(frame), pixels = drawn ? diagramPixels(drawn) : 0
    const off = !drawn ? 'no drawing to copy' : pixels > MAX_DIAGRAM_PIXELS ? 'over the 16.8-megapixel limit' : undefined
    // Transient: the canvas and the SVG's raster, 4 bytes a pixel each; the PNG, its bytes for main and their message.
    // It covers the clipboard's PNG and its decoded bitmap after the drawing is done.
    const charge = 8 * pixels + 3 * Math.min(MAX_PNG_BYTES, 4 * pixels + (64 << 10))
    const png = () => diagramPng(drawn!, backgroundBehind(frame))
    const source = parsedText.get(diagram)
    return [
      { label: 'Copy as image', gesture: 'copy', off, run: () => this.copyImage(charge, png) },
      { label: 'Copy source', gesture: 'copy', off: source ? undefined : 'no source to copy', run: () => this.copyParsed(source!) },
      { label: 'Save as image…', gesture: 'handoff', off, run: () => void this.savePng(charge, png, 'diagram') }
    ]
  }

  private formulaItems(formula: HTMLElement): MenuItem[] {
    const tex = parsedText.get(formula) ?? formula.textContent ?? '' // its text until KaTeX has drawn it
    return [{ label: 'Copy TeX', gesture: 'copy', off: tex ? undefined : 'no source to copy', run: () => this.copyParsed(tex) }]
  }

  /** Copy TeX, Copy source: the parser's text, through the text copy. It is the source between the delimiters or inside
   *  the fence, less a container's marks (a quote's `>`, a list's indent, a table's `\`) and the indent Markdown drops
   *  from a line (a tab after a `>` reads as spaces), with LF line endings. */
  private copyParsed(text: string): void {
    this.copies.cancel()
    const token = window.typose.beginClipboardWrite()
    if (!token) { this.copyStatus.textContent = 'Copy unavailable · use the reader Copy command'; return }
    void window.typose.writeClipboardText(text, token).then(copied => {
      this.copyStatus.textContent = copied ? 'Copied source text' : 'Copy failed · the clipboard write was rejected'
    })
  }

  /** Copy image: the PNG through the page's own clipboard, under its sanitized-write permission, as the sidebar's Copy
   *  path writes its text (handoff.ts). The check for a trusted Copy press (the preload's clipboard token) is the page's
   *  own; main sees no token. `charge` is held from before the PNG exists until the clipboard has read it. Only a
   *  failure is said. */
  private copyImage(charge: number, png: () => Promise<Blob>): void {
    const token = window.typose.beginClipboardWrite()
    if (!token) return this.options.notice('Copy unavailable · use the menu with a click or a key')
    window.typose.cancelClipboardWrite(token) // main's text writer takes no image: the page's clipboard writes it
    let written!: () => void
    const settled = new Promise<void>(done => { written = done })
    // The write is asked for in the press, with the PNG to come; the charge is held until the write settles.
    let dropped = false
    const blob = new Promise<Blob>((ready, failed) => {
      this.transient(charge, async () => {
        ready(await png())
        await settled
      }).catch(error => { dropped = error === DROPPED; failed(error) })
    })
    navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      .catch(error => { if (!dropped) this.options.notice(`Copy failed · ${error instanceof Error ? error.message : String(error)}`) })
      .finally(written)
  }

  /** Copy path: main has the core host resolve the image's own source, and checks the path as a hand-off's. */
  private async copyPath(src: string): Promise<void> {
    const session = this.options.budget?.session
    const result = session === undefined ? { ok: false as const, reason: 'Copy path is unavailable here' }
      : await window.typose.copyImagePath({ session, doc: this.opened.doc, gen: this.opened.gen, src })
    if (!result.ok && result.reason) this.options.notice(result.reason)
  }

  /** Save image as…: the PNG to main, which asks where (save-image.ts). The press opens the save now, as its token lives
   *  a second and a wide diagram takes seconds to draw. A failure is said; success, a cancel and a save a later press
   *  replaced (`latestSave`) aren't. */
  private async savePng(charge: number, png: () => Promise<Blob>, name: string): Promise<void> {
    const slot = window.typose.beginSave()
    if (!slot) return this.options.notice('Saving needs a click or key press on a Typose control')
    latestSave = slot
    const replaced = () => latestSave !== slot
    try {
      const result = await this.transient(charge, async () => {
        if (replaced()) return { ok: false as const, reason: '' }
        const bytes = new Uint8Array(await (await png()).arrayBuffer())
        return replaced() ? { ok: false as const, reason: '' } : window.typose.saveImage(bytes, name, slot)
      })
      if (!result.ok && result.reason) this.options.notice(result.reason)
    } catch (error) {
      if (error !== DROPPED && !replaced()) this.options.notice(`Save failed · ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** `work` held in the lens's copy queue, `bytes` of transient memory charged to the copy share until it settles: one
   *  copy share, so a source copy, a print and this never overlap. A selection's cancel (a scroll, a key) doesn't drop it.
   *  One whose lens was disposed (its tab switched away from or closed) before its turn ends there, rejecting with
   *  `DROPPED`, without reserving or releasing anything. */
  private transient<T>(bytes: number, work: () => Promise<T>): Promise<T> {
    const owner = this.options.budget, generation = this.opened.gen
    let dropped = false
    return this.copies.hold(async () => {
      dropped = this.disposed
      if (dropped) throw DROPPED
      if (!owner || !await owner.reserveCopy(generation, bytes)) throw new Error('the memory budget is full')
      return work()
    }, async () => { if (!dropped) await owner?.reserveCopy(generation, 0) })
  }

  private async follow(a: HTMLAnchorElement, gesture: LocalGesture): Promise<void> {
    const href = a.getAttribute('data-href')
    if (!href || this.stopped || this.paused) return
    if (href.startsWith('typose-wiki:')) return this.options.notice(WIKI_LINKS)
    const generation = this.linkGeneration
    const interaction = this.interaction
    try {
      const target = await this.core.call('resolve', { doc: this.opened.doc, gen: this.opened.gen, href })
      if (this.stopped || this.paused || generation !== this.linkGeneration) return
      if (target.kind === 'external') {
        if (!await window.typose.openExternal(target.url)) a.title = `Not opened: ${href}`
      } else if (target.kind === 'local') {
        if (!await this.options.onOpenLocal?.(target.target, target.path, gesture)) a.title = `Not opened: ${href}`
        else if (/#./.test(href)) this.options.notice(HEADING_JUMP) // `other.md#heading` opened other.md, at its top
      } else if (target.kind === 'executable' || target.kind === 'unsupported') {
        this.options.onExecutable?.(href, target.path)
      } else if (target.kind === 'heading' && interaction === this.interaction) {
        this.atLine = target.line
        this.moved = false
        this.focusJump = true
        delete this.scroller.dataset.ready
        this.settle()
      } else if (target.kind === 'inert') {
        if (href.startsWith('#')) unresolved(a, href) // no heading or footnote has this fragment
        else a.title = `Not opened: ${href}`
        this.options.notice(href.startsWith('#') ? 'Heading or footnote not found in this file' : 'This link has no supported destination')
      }
    } catch (err) {
      if (this.stopped || this.paused || generation !== this.linkGeneration) return
      if (err instanceof CoreCallError && err.code === 'Frozen') this.options.onFrozen(err.message)
      // The local target is missing. resolve only normalizes a path, so the failed open is the first that knows.
      if (err instanceof CoreCallError && err.code === 'NotFound') unresolved(a, href)
      else a.title = `Not opened: ${href}`
      if (!(err instanceof CoreCallError && err.code === 'Frozen'))
        this.options.notice(err instanceof CoreCallError ? `Cannot open link · ${err.message}` : 'Cannot open this link')
    }
  }

  /** One page per frame, and one in flight (plan §2.2, C5). */
  private schedule(): void {
    if (this.scheduled) return
    this.scheduled = true
    requestAnimationFrame(() => {
      this.scheduled = false
      this.pump()
    })
  }

  private pump(): void {
    // The next page begins where this one stops, and the 256 KiB cap chooses that, so a second request would guess it.
    if (this.stopped || this.paused || this.flight) return
    if (this.cursor >= this.blocks) return this.settle()
    const start = this.cursor
    const flight = this.flight = new AbortController()
    const { doc, gen } = this.opened
    void this.core
      .call('page', { doc, lens: 'rendered', gen, start, count: this.limits.maxItems }, flight.signal)
      .then((page) => {
        if (this.stopped || flight.signal.aborted) return
        if (page.items.length === 0) {
          this.stopped = true // nothing more there; asking again would spin
          return
        }
        const frag = document.createDocumentFragment()
        for (const item of page.items) frag.append(this.block(item))
        this.column.append(frag)
        this.cursor = start + page.items.length
        this.settle()
      })
      .catch((err: unknown) => this.failed(err))
      .finally(() => {
        this.flight = undefined
        this.schedule()
      })
  }

  /** Scroll to the block that contains `atLine` once it, or the nearest block above it, is mounted. */
  private settle(): void {
    const line = this.atLine
    if (line === undefined) {
      if (this.cursor >= this.blocks) this.scroller.dataset.ready = '1'
      return
    }
    const blocks = this.column.children
    let fallback: HTMLElement | null = null
    for (const child of blocks) {
      const block = child as HTMLElement
      const start = Number(block.dataset.line)
      const end = start + Math.max(1, Number(block.dataset.lines))
      if (start > line) break
      fallback = block
      if (line < end) {
        this.reveal(block)
        return
      }
    }
    if (this.cursor >= this.blocks) this.reveal(fallback ?? (this.column.lastElementChild as HTMLElement | null))
  }

  /**
   * Put `block` at the top, preserving the reading inset for the first block. `content-visibility` sizes a block
   * for real only once it nears the viewport, so one measurement undershoots; a few frames correct it.
   * `data-ready` waits until that settles.
   */
  private reveal(block: HTMLElement | null): void {
    const gen = ++this.placeGen
    const align = (left: number) => {
      if (gen !== this.placeGen) return
      if (this.stopped || this.paused || this.moved) return this.finishPlace()
      if (block && this.scroller.getClientRects().length > 0) {
        const inset = block === this.column.firstElementChild ? Number.parseFloat(getComputedStyle(this.column).paddingTop) || 0 : 0
        const delta = block.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - inset
        if (Math.abs(delta) >= 2 && left > 0) {
          this.scroller.scrollTop += delta
          requestAnimationFrame(() => align(left - 1))
          return
        }
      }
      this.atLine = undefined
      if (block) this.shown = Number(block.dataset.line)
      if (this.focusJump) {
        this.focusJump = false
        const target = block?.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? block
        if (target) {
          target.tabIndex = -1
          target.focus({ preventScroll: true })
        }
      }
      this.finishPlace()
    }
    requestAnimationFrame(() => align(8))
  }

  private finishPlace(): void {
    if (this.cursor >= this.blocks) this.scroller.dataset.ready = '1'
  }

  private block(item: MdItem): HTMLElement {
    const el = document.createElement('div')
    el.className = 'md-block'
    el.dataset.line = String(item.line)
    el.dataset.lines = String(Math.max(item.lines, 1))
    // The estimate until Chromium has drawn the block once (`contain-intrinsic-size: auto`). Our own, not the file's.
    el.style.containIntrinsicSize = `auto ${Math.max(1, item.lines) * 24}px`
    if (item.note) {
      el.dataset.findNoteUnits = String(item.note.length)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'md-note'
      button.textContent = `${item.note} · Show in Raw at line ${item.line + 1}`
      button.addEventListener('click', () => this.options.onShowRaw(item.line))
      el.append(button)
    } else {
      el.innerHTML = item.html
      const heading = el.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6')
      if (heading && item.slug && Number(heading.tagName.slice(1)) <= 3) {
        const entry = document.createElement('button')
        entry.type = 'button'
        entry.textContent = heading.textContent
        entry.dataset.line = String(item.line)
        entry.style.paddingLeft = `${8 + (Number(heading.tagName.slice(1)) - 1) * 12}px`
        entry.addEventListener('click', () => this.goTo(item.line + 1))
        this.outlineNav.append(entry)
        this.outline.hidden = this.outlineNav.childElementCount < 3
      }
      // Enhancements keep native source-map ancestors intact. Every asynchronous result belongs to this lens.
      requestAnimationFrame(() => {
        this.extras = this.extras.then(async () => {
          // A diagram's transit goes back to the budget even once this lens has stopped: the budget, not the lens, holds it.
          if (!this.stopped) await markdownExtras(el, () => !this.stopped, bytes => this.stopped ? Promise.resolve(false) : this.options.budget?.growRendered(this.opened.gen, bytes) ?? Promise.resolve(false),
            bytes => this.options.budget?.growTransit(this.opened.gen, bytes) ?? Promise.resolve(false))
        }).catch(error => { console.error('Markdown enhancement failed', error) })
      })
      for (const image of el.querySelectorAll<HTMLElement>('.tp-img')) this.images.add(image)
      for (const a of el.querySelectorAll('a')) {
        const dest = a.getAttribute('data-href')
        if (dest?.startsWith('typose-wiki:')) { unresolved(a, ''); a.title = WIKI_LINKS } // nothing follows wiki links yet
        else if (dest) a.title = dest // the tooltip shows the target (plan §2.4); the href stays "#"
        if (!(a.textContent ?? '').trim()) a.setAttribute('aria-label', dest || 'Link')
      }
      for (const input of el.querySelectorAll('input'))
        if (input instanceof HTMLInputElement && input.type === 'checkbox' && !input.hasAttribute('aria-label'))
          input.setAttribute('aria-label', input.checked ? 'Completed task' : 'Task')
      for (const code of el.querySelectorAll<HTMLElement>('pre > code:not(.language-mermaid)')) {
        if (!code.querySelector('[data-source-map]')) continue
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'md-code-copy lens-button'
        button.setAttribute('aria-label', 'Copy code')
        button.title = 'Copy code'
        button.append(iconElement('copy'))
        button.dataset.clipboardCopy = 'true'
        button.addEventListener('click', () => {
          this.copyAll = false
          const range = document.createRange()
          range.selectNodeContents(code)
          const selection = window.getSelection()
          selection?.removeAllRanges(); selection?.addRange(range)
          void this.copy()
        })
        code.parentElement!.prepend(button)
      }
    }
    return el
  }

  /** A refused page stops the lens. `Frozen` reaches App's banner. A replaced generation and a cancel are dropped. */
  private failed(err: unknown): void {
    if (err instanceof CoreCallError && (err.code === 'CoreGone' || err.code === 'Cancelled')) return
    this.stopped = true
    if (err instanceof CoreCallError && err.code === 'Frozen') this.options.onFrozen(err.message)
    else if (!(err instanceof CoreCallError && err.code === 'Stale')) console.error('rendered page failed', err)
  }
}
