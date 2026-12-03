import type { Opened, SourceSpan, StructuredNode, TranscriptItem, TranscriptText, TranscriptTool } from '../../shared/protocol'
import { CoreCallError, type CoreClient } from '../core'
import type { LocalGesture } from '../reader-window'
import type { StructuredSource } from './structured-source'
import { RENDERED_PER_UNIT } from './rendered-charge'
import type { RenderedImages } from './images'
import { TEXT_NAMES } from '../card'

const make = (tag: string, text?: string, className?: string): HTMLElement => {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (className) element.className = className
  return element
}
/** A node's text, a string decoded. A cut preview (`more`) ends mid-token: it's closed after its last whole escape, at
 *  most 6 characters back (`\uXXXX`), less a high surrogate whose pair the cut split. The renderer has no other
 *  decoder for one: Rows' summaries are decoded natively. */
const string = (node?: StructuredNode): string => {
  if (!node) return ''
  if (node.kind !== 'string') return node.text
  for (let cut = 0; cut <= (node.more ? 6 : 0); cut++) {
    try {
      const text = JSON.parse(node.text.slice(0, node.text.length - cut) + (node.more ? '"' : '')) as string
      return node.more ? text.replace(/[\uD800-\uDBFF]$/, '') : text
    } catch {
      // a shorter cut
    }
  }
  return node.text
}
/** `n` and its noun, singular for one. */
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
/** A tool call's path (POSIX capability spec §4), by its text alone: absolute, in this system's own form, written as
 *  the core's literal-path checks take it (no `..`, no `~`, UNC or device form, nor a `\` off Windows), and naming a
 *  file the folder sidebar opens. For drawing only: the core checks it again at the click, and nothing is opened or
 *  probed before then. */
export function toolPath(text: string, windows = navigator.platform.startsWith('Win')): boolean {
  if (windows ? !/^[a-z]:[\\/]/i.test(text) : !/^\/(?!\/)/.test(text) || text.includes('\\')) return false
  // oxlint-disable-next-line no-control-regex -- the core refuses these characters in a local path
  if (/[\u0000-\u001f<>"|?*]/.test(text)) return false
  // Control, format, line and paragraph separator, and default-ignorable characters: a link shows the value decoded,
  // where they act unseen.
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text)) return false
  const names = text.slice(windows ? 3 : 1).split(windows ? /[\\/]/ : '/')
  return names.every((name) => name === '' || name === '.' || (name !== '..' && name.length <= 255 && !name.includes(':') &&
    !/[. ]$/.test(name) && !/^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(name))) &&
    TEXT_NAMES.test(names.at(-1)!)
}
interface Options {
  /** `link`: for each child of `node`, a link to show in place of its value, if it has one. */
  tree(node: StructuredNode, record: number, path?: string, link?: (child: StructuredNode) => HTMLElement | undefined): Promise<HTMLElement>
  /** The Tree's notice that `count` more nodes would pass its display limit, if they would. */
  limit(count: number): HTMLElement | undefined
  /** `count` Tree nodes left the page: they no longer count toward the display limits. */
  unmounted(count: number): void
  select(element: HTMLElement, span: SourceSpan): void
  rows(record?: number): void
  frozen(error: unknown): void
  /** `tool`: `target` is a tool call's path (`toolPath`), which opens through an open folder. */
  openLocal?(target: string, path: string, gesture: LocalGesture, tool?: true): Promise<boolean>
  notice(message: string): void
  reserve(bytes: number): Promise<boolean>
  /** A page's embedded images, each loaded image's allowance charged by `grow`. */
  images(grow: (bytes: number) => Promise<boolean>): RenderedImages
}
/** One page's DOM, shown or being built: what its HTML, literal text and images are charged, and the signal its
 *  queries take, aborted once another page replaces it or supersedes its build. */
interface Pane {
  bytes: number
  abort: AbortController
  signal: AbortSignal
  images: RenderedImages
  /** Live tail (Z95): the order its items were asked under (`TranscriptInfo.revision`). */
  revision: number
}
/** Live tail (Z95): where the reader was, kept across a new order. Following: the last page was at its end. Else the
 *  first item on screen, by its record, its place in the page and its offset from the top; and in either case the
 *  open details and the focus, each by its item's record. */
interface Place {
  follow: boolean
  line?: number
  slot?: number
  offset?: number
  open: Set<string>
  focus?: { line: string; at: number }
}
/** Z95: whether a page drawn under `drawn` is drawn again for `info`: a new order, or a new count of failed lines. */
export function redraws(drawn: { revision: number; failed: number } | undefined, info: StructuredSource['info']): boolean {
  const t = info.transcript
  return !!t?.ready && !!drawn && (t.revision !== drawn.revision || (info.failed ?? 0) !== drawn.failed)
}
/** A query asked under an order a re-finish replaced: the next page drawn asks again (`update`). */
const stale = (error: unknown): boolean => error instanceof CoreCallError && error.code === 'Stale'
const FOCUSABLE = 'summary, button, a[href], input, [tabindex]'
/** The snapshot's allowance for one character of mounted HTML: its DOM nodes, its text and the HTML string. Literal
 *  text is one text node: Rendered's allowance for a unit of text (`RENDERED_PER_UNIT`). */
const CHAR_BYTES = 1280
/** Per core document generation (`doc:gen`): the image loads of its Transcript pages replaced or closed, until they
 *  settle. The core holds two image slots per document generation, and those loads keep theirs until then; a page shown
 *  next loads after them, whichever lens, tab activation or card shows it. A settled entry is deleted. */
const draining = new Map<string, Promise<void>>()
/** Native graph descriptors own ordering and links; this view only presents bounded pages. */
export class TranscriptView {
  private serial = 0
  private start = 0
  private showEvents = false
  private history: number[] = []
  private shown?: Pane
  private building?: Pane
  /** The shown page's order and failed count, and whether it reaches the end (Z95). */
  private drawn?: { revision: number; failed: number }
  private last = false
  /** Z95: the first page was asked under an order a re-finish replaced, so nothing shows: the next update asks again. */
  private again = false
  constructor(
    private readonly host: HTMLElement,
    private readonly core: CoreClient,
    private readonly source: StructuredSource,
    private readonly opened: Opened,
    private readonly signal: AbortSignal,
    private readonly options: Options
  ) {}

  /** Only the shown page and the one being built are reserved: reading to the end holds one page's charge, and the lens
   *  releases it when it unmounts. `commit` runs as the page is shown: Next and Previous move the history then. */
  async show(start = this.start, commit?: () => void, keep?: Place): Promise<void> {
    const epoch = ++this.serial,
      abort = new AbortController(),
      pane: Pane = {
        bytes: 0,
        abort,
        signal: AbortSignal.any([this.signal, abort.signal]),
        // An image's allowance is its page's. A frozen or closed lens reserves nothing more (`charge`), so it loads none.
        images: this.options.images((bytes) =>
          this.signal.aborted ? Promise.resolve(false) : this.charge(pane, bytes).then(() => true, () => false)
        ),
        revision: this.source.info.transcript?.revision ?? 0
      }
    // Its images wait until it's shown and the pages before it have let go of the core's image slots (`build`).
    pane.images.pause()
    const key = `${this.opened.doc}:${this.opened.gen}`
    // A page replaced or superseded stops its image loads and revokes their Blob URLs; its charge goes with the page.
    abort.signal.addEventListener(
      'abort',
      () => {
        const drained = Promise.all([draining.get(key), pane.images.dispose()]).then(() => undefined)
        draining.set(key, drained)
        void drained.finally(() => {
          if (draining.get(key) === drained) draining.delete(key)
        })
      },
      { once: true }
    )
    // A build this one supersedes stops, its group, tool and text queries with it.
    this.building?.abort.abort()
    this.building = pane
    try {
      await this.build(start, epoch, pane, commit, keep)
    } catch (error) {
      // Z95: asked under an order a re-finish replaced; the new order's info draws the page again (`update`).
      if (!abort.signal.aborted && !stale(error)) throw error
      if (!abort.signal.aborted && !this.shown) this.again = true
    } finally {
      // The page this one replaced is released, or this one, if a newer page replaced it first.
      if (this.building === pane) this.building = undefined
      // A page never shown (its build threw, or was cut short) is disposed as a replaced one is.
      if (this.shown !== pane) abort.abort()
      if (!this.signal.aborted) void this.options.reserve(this.held())
    }
  }
  /** The lens is gone: its pages' image loads stop and their Blob URLs are revoked. A freeze keeps what's shown. */
  dispose(): void {
    this.shown?.abort.abort()
    this.building?.abort.abort()
  }
  /** Z95: the source's info changed. A new order, once ready, or a new count of failed lines, draws the page again
   *  where the reader was (`place`); anything else leaves the page as it is, its open details and its scroll. */
  async update(): Promise<void> {
    const pane = this.building ?? this.shown,
      transcript = this.source.info.transcript
    if (!transcript?.ready) return
    // A first page not yet asked asks under the new order; one that ended `Stale` is asked again now.
    if (!pane) {
      if (this.again) {
        this.again = false
        await this.show(this.start)
      }
      return
    }
    // A page under way to this order is the one to show: drawing it again on every source update could never end.
    if (pane === this.building ? transcript.revision === pane.revision : !redraws(this.drawn, this.source.info)) return
    await this.show(this.start, undefined, this.shown ? this.place() : undefined)
  }
  /** Z95: where the reader is on the shown page: at its end, if it's the last, or its first item on screen; with the
   *  open details and the focus, each by the record of the item it's in. */
  private place(): Place {
    const scroller = this.host.parentElement!,
      top = scroller.getBoundingClientRect().top
    const items = [...this.host.querySelectorAll<HTMLElement>('.transcript-pane > [data-record]')]
    const follow = this.last && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4
    const slot = items.findIndex((item) => item.getBoundingClientRect().bottom > top)
    const open = new Set<string>()
    for (const item of items) {
      if (item instanceof HTMLDetailsElement && item.open) open.add(`${item.dataset.record}:`)
      item.querySelectorAll<HTMLDetailsElement>(':scope > details').forEach((details, at) => {
        if (details.open) open.add(`${item.dataset.record}:${at}`)
      })
    }
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null,
      holder = active && this.host.contains(active) ? active.closest<HTMLElement>('.transcript-pane > [data-record]') : null
    const focus = holder ? { line: holder.dataset.record!, at: [...holder.querySelectorAll(FOCUSABLE)].indexOf(active!) } : undefined
    if (follow || slot < 0) return { follow, open, focus }
    return { follow, line: Number(items[slot]!.dataset.record), slot, offset: items[slot]!.getBoundingClientRect().top - top, open, focus }
  }
  /** Z95: the reader's place again, on the page just drawn: at its end, or its item on screen where it was, if the
   *  new order still has it; its open details reopened; and the focus where it was, or in the lens. Following, what
   *  loads after (the details reopened, images) keeps the end in view, until the reader moves or the page goes. */
  private restore(keep: Place, focused: boolean, pane: Pane): void {
    const scroller = this.host.parentElement!
    const item = (line: number | string) =>
      this.host.querySelector<HTMLElement>(`.transcript-pane > [data-record="${line}"]`)
    if (keep.follow) {
      const resize = new ResizeObserver(() => { scroller.scrollTop = scroller.scrollHeight }),
        stop = () => resize.disconnect()
      resize.observe(this.host.firstElementChild!)
      pane.signal.addEventListener('abort', stop, { once: true })
      for (const type of ['wheel', 'pointerdown', 'keydown']) scroller.addEventListener(type, stop, { once: true, signal: pane.signal })
      scroller.scrollTop = scroller.scrollHeight
    } else if (keep.line !== undefined) {
      const at = item(keep.line)
      if (at) scroller.scrollTop += at.getBoundingClientRect().top - scroller.getBoundingClientRect().top - keep.offset!
    }
    for (const key of keep.open) {
      const [line, at] = key.split(':'),
        holder = item(line!)
      const details = at ? holder?.querySelectorAll<HTMLDetailsElement>(':scope > details')[Number(at)] : holder
      if (details instanceof HTMLDetailsElement) details.open = true
    }
    if (!focused) return
    const target = keep.focus && item(keep.focus.line)?.querySelectorAll<HTMLElement>(FOCUSABLE)[keep.focus.at]
    ;(target ?? scroller).focus({ preventScroll: true })
  }
  /** A page's later load failed: it says so, unless the page was replaced or superseded, which aborted it, or asked
   *  under an order a re-finish replaced, whose page is drawn again. */
  private lost(pane: Pane): (error: unknown) => void {
    return (error) => {
      if (!pane.signal.aborted && !stale(error)) this.options.frozen(error)
    }
  }
  private held(): number {
    return (this.shown?.bytes ?? 0) + (this.building?.bytes ?? 0)
  }
  /** Charges `bytes` to `pane` before they mount, unless it's off the screen already; refused, they don't mount. */
  private async charge(pane: Pane, bytes: number): Promise<void> {
    pane.bytes += bytes
    if (this.signal.aborted || (pane !== this.shown && pane !== this.building)) return
    if (await this.options.reserve(this.held())) return
    pane.bytes -= bytes
    throw new Error('Transcript display exceeds the memory budget · use Rows or Raw')
  }
  /** A page `commit` moves to (Next, Previous) starts at its top, not where the last one was scrolled to. */
  private async build(start: number, epoch: number, pane: Pane, commit?: () => void, keep?: Place): Promise<void> {
    const anchor = keep?.line === undefined ? {} : { line: keep.line, slot: keep.slot }
    const page = await this.core.call(
      'structuredTranscript',
      { ref: this.source.info.ref, transcript: pane.revision, start, count: 20, events: this.showEvents, ...anchor },
      pane.signal
    )
    if (pane.signal.aborted || epoch !== this.serial) return
    // Z95: following, a page the new order filled turns to the next, as Raw follows the end.
    if (keep?.follow && page.next !== undefined) {
      this.history.push(page.start)
      return this.build(page.next, epoch, pane, commit, keep)
    }
    // Its item kept in place moved the page: the pages before it move as far.
    if (page.start !== start) this.history = this.history.map((at) => Math.max(0, at + page.start - start))
    start = page.start
    this.start = start
    const body = make('div', undefined, 'transcript-pane'),
      controls = make('div', undefined, 'transcript-controls')
    if (page.events) {
      const label = make('label'),
        check = document.createElement('input')
      check.type = 'checkbox'
      check.checked = this.showEvents
      check.onchange = () => {
        this.showEvents = check.checked
        void this.show(0, () => (this.history = [])).catch(this.options.frozen)
      }
      label.append(check, document.createTextNode(` Show ${page.events.toLocaleString()} session events`))
      controls.append(label)
    }
    if (this.source.info.failed) {
      const failed = make(
        'button',
        `${this.source.info.failed} lines couldn’t be parsed · View in Rows`,
        'structured-problem'
      )
      failed.onclick = () => this.options.rows()
      controls.append(failed)
    }
    body.append(controls)
    for (const item of page.items) {
      if (pane.signal.aborted || epoch !== this.serial) return
      const element = await this.item(item, pane)
      element.dataset.record = String(item.record) // its place, kept across a new order (`place`)
      body.append(element)
    }
    if (pane.signal.aborted || epoch !== this.serial) return
    // The history moves as the page is shown, so its navigation is made after.
    commit?.()
    const navigation = make('div', undefined, 'structured-pagination')
    if (this.history.length) {
      const previous = make('button', 'Previous turns')
      // One page at a time: a click while a page builds is ignored.
      previous.onclick = () => {
        if (!this.building) void this.show(this.history.at(-1)!, () => this.history.pop()).catch(this.options.frozen)
      }
      navigation.append(previous)
    }
    if (page.next !== undefined) {
      const next = make('button', 'Next turns')
      next.onclick = () => {
        if (!this.building) void this.show(page.next!, () => this.history.push(start)).catch(this.options.frozen)
      }
      navigation.append(next)
    }
    navigation.append(
      make('span', `${page.items.length ? start + 1 : 0}–${start + page.items.length} of ${page.total}`)
    )
    body.append(navigation)
    // The page this one replaces stops what it still had loading, and gives back its Trees' nodes.
    this.shown?.abort.abort()
    this.options.unmounted(this.host.querySelectorAll('.tree-entry').length)
    const focused = this.host.contains(document.activeElement)
    this.host.replaceChildren(body)
    if (commit) this.host.parentElement!.scrollTop = 0
    if (keep) this.restore(keep, focused, pane)
    this.shown = pane
    this.drawn = { revision: pane.revision, failed: this.source.info.failed ?? 0 }
    this.last = page.next === undefined
    void (draining.get(`${this.opened.doc}:${this.opened.gen}`) ?? Promise.resolve()).then(() => pane.images.resume())
  }
  /** One item, or why it couldn't be shown: one item's failure never fails its page. */
  private async item(item: TranscriptItem, pane: Pane): Promise<HTMLElement> {
    try {
      return await this.render(item, pane)
    } catch (error) {
      if (pane.signal.aborted || stale(error) || (error instanceof CoreCallError && error.code === 'Frozen')) throw error
      return this.problem(item, error)
    }
  }
  /** Why `item` couldn't be shown, with View in Rows. */
  private problem(item: TranscriptItem, error: unknown): HTMLElement {
    const problem = make(
      'button',
      `This item couldn’t be shown · ${error instanceof Error ? error.message : String(error)} · View in Rows`,
      'structured-problem'
    )
    // A branch or sidechain's record is its first member in file order, which can be a hidden results-only one.
    problem.onclick = () => this.options.rows(item.kind === 'branch' || item.kind === 'sidechain' ? undefined : item.record)
    return problem
  }
  private async render(item: TranscriptItem, pane: Pane): Promise<HTMLElement> {
    if (item.kind === 'branch' || item.kind === 'sidechain' || item.kind === 'conversation') {
      const group = document.createElement('details')
      group.className = 'transcript-conversation'
      group.dataset.transcriptItem = String(item.id)
      group.open = item.kind === 'conversation'
      group.append(
        make(
          'summary',
          item.kind === 'branch'
            ? `${count(item.children, 'message')} on another branch`
            : item.kind === 'sidechain'
              ? `Sidechain · ${count(item.children, 'message')}`
              : `Conversation ${item.record + 1} · line ${item.record + 1} · ${count(item.children, 'turn')}`
        )
      )
      // A dataset line's other keys (brief §5.4), on its divider, when it has any besides its conversation.
      if (item.kind === 'conversation' && (item.root.children ?? 0) > 1) group.append(this.lineMetadata(item))
      // A branch's or sidechain's members are off the main chain, and set apart (structured.css .transcript-group).
      const children = make('div', undefined, item.kind === 'conversation' ? undefined : 'transcript-group')
      group.append(children)
      let loaded = false
      // A load the reader asked for that fails says so in the group, as a failing item does on its page.
      const failed = (error: unknown) => {
        if (pane.signal.aborted || stale(error) || (error instanceof CoreCallError && error.code === 'Frozen')) this.lost(pane)(error)
        else children.append(this.problem(item, error))
      }
      const load = async (start: number) => {
        const page = await this.core.call(
          'structuredTranscript',
          { ref: this.source.info.ref, transcript: pane.revision, start, count: 20, group: item.id, events: this.showEvents },
          pane.signal
        )
        if (pane.signal.aborted) return
        for (const child of page.items) children.append(await this.item(child, pane))
        if (page.next !== undefined) {
          const more = make('button', 'Show more messages')
          more.onclick = () => {
            more.remove()
            void load(page.next!).catch(failed)
          }
          children.append(more)
        }
      }
      group.addEventListener('toggle', () => {
        if (group.open && !loaded) {
          loaded = true
          void load(0).catch(failed)
        }
      })
      if (group.open) {
        loaded = true
        await load(0)
      }
      return group
    }
    if (item.kind === 'event') {
      const event = document.createElement('details')
      event.className = 'session-event transcript-turn'
      event.dataset.line = String(item.record)
      event.append(make('summary', `Session event · line ${item.record + 1}`))
      this.lazyTree(event, item.root, item.record)
      return event
    }
    const system = item.role === 'system' || item.role === 'developer'
    const turn = system ? document.createElement('details') : make('section')
    turn.className = 'transcript-turn'
    turn.dataset.line = String(item.record)
    turn.dataset.transcriptItem = String(item.id)
    turn.append(
      make(
        system ? 'summary' : 'h2',
        system
          ? 'System prompt'
          : `${item.role ? item.role[0]!.toUpperCase() + item.role.slice(1) : 'Unknown'}${item.timestamp ? ' · ' + item.timestamp : ''}`
      )
    )
    // A Tree row selects itself (structured.ts), and keeps that selection.
    turn.addEventListener('click', (event) => {
      if (!(event.target as HTMLElement).closest('button,a,summary,input,.tree-row')) this.options.select(turn, item.span)
    })
    let tools: TranscriptTool[] = []
    if (item.tools) {
      const first = await this.core.call(
        'structuredTranscriptTools',
        { ref: this.source.info.ref, transcript: pane.revision, item: item.id, start: 0, count: 32 },
        pane.signal
      )
      tools = first.tools
      // Further tool pages are always reachable, rather than disappearing behind the preview bound.
      if (first.next !== undefined) {
        const more = make('button', 'Show more tool calls')
        more.onclick = () => {
          more.remove()
          void this.moreTools(turn, item, first.next!, pane).catch(this.lost(pane))
        }
        turn.append(more)
      }
    }
    const used = new Set<number>()
    await this.content(turn, item.content, item.record, pane, item, tools, used)
    for (const tool of tools) if (!used.has(tool.ordinal) && !pane.signal.aborted) turn.append(await this.tool(item, tool, pane))
    const metadata = document.createElement('details')
    metadata.append(make('summary', 'Message metadata'))
    this.lazyTree(metadata, item.root, item.record)
    turn.append(metadata)
    return turn
  }
  private async moreTools(parent: HTMLElement, item: TranscriptItem, start: number, pane: Pane): Promise<void> {
    const page = await this.core.call(
      'structuredTranscriptTools',
      { ref: this.source.info.ref, transcript: pane.revision, item: item.id, start, count: 32 },
      pane.signal
    )
    for (const tool of page.tools) parent.append(await this.tool(item, tool, pane))
    if (page.next !== undefined) {
      const more = make('button', 'Show more tool calls')
      more.onclick = () => {
        more.remove()
        void this.moreTools(parent, item, page.next!, pane).catch(this.lost(pane))
      }
      parent.append(more)
    }
  }
  /** Brief §5.4's `name(args summary)`: a string input's text, or an object's first fields as `key: value`, in at most
   *  80 characters, with ` …` when cut. Nothing once its page is dropped: the fields query takes the source's signal,
   *  not the page's. */
  private async arguments(input: StructuredNode | undefined, record: number, pane: Pane): Promise<string> {
    if (!input || pane.signal.aborted) return ''
    const value = (field: StructuredNode) =>
      field.kind === 'object' ? '{…}' : field.kind === 'array' ? '[…]' : field.kind === 'string' ? `"${string(field)}"` : field.text
    const text = (
      input.container === undefined
        ? string(input)
        : (await this.fields(input, record)).map((field) => `${field.key ?? field.ordinal}: ${value(field)}`).join(', ')
    ).replace(/\s+/g, ' ')
    return text.length > 80 || input.more ? text.slice(0, 80) + ' …' : text
  }
  private async tool(item: TranscriptItem, tool: TranscriptTool, pane: Pane): Promise<HTMLElement> {
    const disclosure = document.createElement('details')
    disclosure.className = 'transcript-tool'
    disclosure.dataset.toolId = tool.id
    disclosure.append(make('summary', `${tool.name}(${await this.arguments(tool.input, item.record, pane)})`))
    let loaded = false
    const results = async (start: number) => {
      const page = await this.core.call(
        'structuredTranscriptTools',
        { ref: this.source.info.ref, transcript: pane.revision, item: item.id, call: tool.ordinal, start, count: 32 },
        pane.signal
      )
      for (const result of page.results) {
        const block = make('div', undefined, 'transcript-tool-result')
        block.append(make('strong', `Tool result · line ${result.record + 1}`))
        await this.content(block, result.content ?? result.block, result.record, pane)
        disclosure.append(block)
      }
      if (page.next !== undefined) {
        const more = make('button', 'Show more tool results')
        more.onclick = () => {
          more.remove()
          void results(page.next!).catch(this.lost(pane))
        }
        disclosure.append(more)
      }
    }
    disclosure.addEventListener('toggle', () => {
      if (!disclosure.open || loaded) return
      loaded = true
      void (async () => {
        if (tool.input) disclosure.append(await this.options.tree(tool.input, item.record, undefined, (field) => this.pathLink(field)))
        if (tool.results) await results(0)
      })().catch(this.lost(pane))
    })
    return disclosure
  }
  /** A field of a tool call's input whose whole value is a tool-call path: a link that opens it as a Markdown link's
   *  click opens a local file, and says why when it can't, as a failed Markdown link does. */
  private pathLink(field: StructuredNode): HTMLElement | undefined {
    const path = field.kind === 'string' && field.key !== undefined && !field.more ? string(field) : '',
      open = this.options.openLocal
    if (!open || !toolPath(path)) return undefined
    const link = make('a', path, 'text tree-path')
    link.setAttribute('href', '#')
    link.addEventListener('click', (event) => {
      event.preventDefault()
      const gesture: LocalGesture = { mode: event.shiftKey ? 'side' : event.ctrlKey || event.metaKey ? 'tab' : 'peek', trigger: link }
      void open(path, path, gesture, true).then(
        (opened) => { if (!opened) link.title = `Not opened: ${path}` },
        (error: unknown) => {
          if (error instanceof CoreCallError && error.code === 'Frozen') return this.options.frozen(error)
          const missing = error instanceof CoreCallError && error.code === 'NotFound'
          link.classList.toggle('md-unresolved', missing)
          link.title = `${missing ? 'Not found' : 'Not opened'}: ${path}`
          this.options.notice(`Cannot open link · ${error instanceof Error ? error.message : String(error)}`)
        }
      )
    })
    return link
  }
  private lazyTree(disclosure: HTMLDetailsElement, node: StructuredNode, record: number): void {
    let loaded = false
    disclosure.addEventListener('toggle', () => {
      if (disclosure.open && !loaded) {
        loaded = true
        void this.options
          .tree(node, record)
          .then((tree) => disclosure.append(tree))
          .catch(this.options.frozen)
      }
    })
  }
  /** A dataset line's top-level keys, each its own Tree, but for its first `messages`: the conversation the graph read. */
  private lineMetadata(item: TranscriptItem): HTMLDetailsElement {
    const metadata = document.createElement('details')
    metadata.append(make('summary', 'Line metadata'))
    let conversation = true
    const load = async (start: number) => {
      const page = await this.source.children(item.root.container!, start, item.record)
      // Its Trees count toward the lens's display limit, as any Tree's do.
      const limit = this.options.limit(page.nodes.length)
      if (limit) {
        metadata.append(limit)
        return
      }
      for (const field of page.nodes) {
        if (conversation && field.key === 'messages') conversation = false
        else metadata.append(await this.options.tree(field, item.record, `$[${JSON.stringify(field.key)}]`))
      }
      if (page.next !== undefined) {
        const more = make('button', 'Show more line metadata')
        more.onclick = () => {
          more.remove()
          void load(page.next!).catch(this.options.frozen)
        }
        metadata.append(more)
      }
    }
    let loaded = false
    metadata.addEventListener('toggle', () => {
      if (metadata.open && !loaded) {
        loaded = true
        void load(0).catch(this.options.frozen)
      }
    })
    return metadata
  }
  private async fields(node: StructuredNode, record: number): Promise<StructuredNode[]> {
    if (node.container === undefined) return []
    const page = await this.source.children(node.container, 0, record, node.scope)
    return page.nodes
  }
  private async content(
    parent: HTMLElement,
    node: StructuredNode | undefined,
    record: number,
    pane: Pane,
    item?: TranscriptItem,
    tools: TranscriptTool[] = [],
    used = new Set<number>()
  ): Promise<void> {
    if (!node || pane.signal.aborted) return
    if (node.kind === 'string') {
      await this.markdown(parent, node, record, pane)
      return
    }
    if (node.kind !== 'array' || node.container === undefined) {
      if (node.kind !== 'null') {
        const extra = document.createElement('details')
        extra.append(make('summary', 'Content'))
        this.lazyTree(extra, node, record)
        parent.append(extra)
      }
      return
    }
    const blocks = async (start: number) => {
      const page = await this.source.children(node.container!, start, record)
      for (const block of page.nodes) {
        if (pane.signal.aborted) return
        if (item?.linkedResults.some((span) => span.start === block.span.start && span.end === block.span.end)) continue
        const fields = await this.fields(block, record),
          type = string(fields.find((field) => field.key === 'type')),
          text = fields.find((field) => field.key === 'text')
        const call = tools.find(
          (tool) => tool.block.span.start === block.span.start && tool.block.span.end === block.span.end
        )
        if (call && item) {
          used.add(call.ordinal)
          parent.append(await this.tool(item, call, pane))
          continue
        }
        if ((type === 'text' || type === 'input_text' || type === 'output_text') && text) {
          await this.markdown(parent, text, record, pane)
          continue
        }
        if (type === 'image' || type === 'image_url' || type === 'input_image') {
          await this.image(parent, fields, record, pane)
          continue
        }
        const extra = document.createElement('details')
        extra.append(
          make(
            'summary',
            type === 'thinking' || type === 'summary_text' ? 'Thinking' : type === 'tool_result' ? 'Tool result (unmatched)' : type || block.kind
          )
        )
        this.lazyTree(extra, block, record)
        parent.append(extra)
      }
      if (page.next !== undefined) {
        const more = make('button', 'Show more content blocks')
        more.onclick = () => {
          more.remove()
          void blocks(page.next!).catch(this.lost(pane))
        }
        parent.append(more)
      }
    }
    await blocks(0)
  }
  /** Claude's base64 `source.data`, or an OpenAI `data:` URL, loads through the bounded image path (Z43): its node
   *  carries the JSON string's source span, never the payload, which the core reads. Anything else is a placeholder
   *  until the remote-image gate (§4.6) lands: an http(s) URL is a remote image, and the rest isn't one to load. */
  private async image(parent: HTMLElement, fields: StructuredNode[], record: number, pane: Pane): Promise<void> {
    const image = fields.find((field) => field.key === 'image_url' || field.key === 'source')
    const inner = image?.container !== undefined ? await this.fields(image, record) : []
    const field = (key: string) => inner.find((value) => value.key === key)
    const link = image?.kind === 'string' ? image : field('url'),
      url = string(link)
    // A `source` of another type (`url`) isn't embedded, whatever its URL.
    const data =
      image?.key === 'source'
        ? string(field('type')) === 'base64' ? field('data') : undefined
        : /^data:/i.test(url) ? link : undefined
    if (data?.kind === 'string' && !data.scope) {
      const node = make('p', undefined, 'transcript-image')
      node.dataset.embedded = `${data.span.start},${data.span.end}`
      // The declared type, where the core's reason wouldn't name it: the core goes by the bytes, never by this.
      const type = string(field('media_type')).slice(0, 64)
      node.dataset.alt = !type || /^image\/(png|jpeg|gif|webp)$/i.test(type) ? 'Image' : `Image · ${type}`
      parent.append(node)
      pane.images.add(node)
      return
    }
    parent.append(
      make(
        'p',
        /^https?:/i.test(url)
          ? 'Remote image · not loaded · inspect the source in Message metadata'
          : 'Image preview unavailable · inspect embedded data in Message metadata',
        'transcript-image-placeholder'
      )
    )
  }
  /** A string node's whole text: its preview when that's all of it, else its source (at most the text query's 64 KiB). */
  private async whole(node: StructuredNode, signal: AbortSignal): Promise<string> {
    const view = this.opened.view
    if (!node.more || !view) return string(node)
    const bytes = await this.core.call(
      'sourceBytes',
      { view, start: node.span.start, count: node.span.end - node.span.start },
      signal
    )
    return string({ ...node, more: false, text: new TextDecoder(this.opened.encoding, { ignoreBOM: true }).decode(bytes) })
  }
  private async markdown(parent: HTMLElement, node: StructuredNode, record: number, pane: Pane): Promise<void> {
    if (node.span.end - node.span.start > 65536) {
      const preview = string(node) + ' … (source preview)'
      await this.charge(pane, preview.length * RENDERED_PER_UNIT)
      parent.append(make('pre', preview, 'transcript-text'))
      const raw = make('button', 'View complete content in Rows')
      raw.onclick = () => this.options.rows(record)
      parent.append(raw)
      return
    }
    const holder = make('div', undefined, 'transcript-markdown md-content')
    parent.append(holder)
    /** The text, literally and whole, in place of its Markdown. */
    const literal = async () => {
      const text = await this.whole(node, pane.signal)
      await this.charge(pane, text.length * RENDERED_PER_UNIT)
      holder.replaceWith(make('pre', text, 'transcript-text'))
    }
    const load = async (block: number) => {
      let page: TranscriptText
      try {
        page = await this.core.call(
          'structuredTranscriptText',
          { ref: this.source.info.ref, start: node.span.start, end: node.span.end, block },
          pane.signal
        )
      } catch (error) {
        // A block whose HTML passes the core's display bound: the text shows literally, and whole, instead.
        if (!(error instanceof CoreCallError && error.code === 'Refused')) throw error
        await literal()
        return
      }
      if (pane.signal.aborted) return
      // A block the core turned into a note (nested too deep, too large) comes as empty HTML: as refused, so literal.
      if (page.html.some((html) => !html)) {
        await literal()
        return
      }
      await this.charge(pane, page.html.reduce((chars, html) => chars + html.length, 0) * CHAR_BYTES)
      for (const html of page.html) {
        const fragment = make('div', undefined, 'md-block')
        fragment.innerHTML = html
        holder.append(fragment)
      }
      if (page.next !== undefined) {
        const more = make('button', 'Show more text')
        more.onclick = () => {
          more.remove()
          void load(page.next!).catch(this.lost(pane))
        }
        holder.append(more)
      }
    }
    holder.addEventListener('click', (event) => {
      const anchor = (event.target as HTMLElement).closest<HTMLElement>('a')
      if (!anchor) return
      event.preventDefault()
      // Only `data-href` names a target: the sanitizer leaves a dropped one (javascript:, data:) a bare `href="#"`.
      const target = anchor.dataset.href
      if (target && this.options.openLocal)
        void this.options
          .openLocal(target, this.opened.path ?? '', {
            mode: (event as MouseEvent).shiftKey
              ? 'side'
              : (event as MouseEvent).ctrlKey || (event as MouseEvent).metaKey
                ? 'tab'
                : 'peek',
            trigger: anchor
          })
          .catch(this.options.frozen)
    })
    await load(0)
  }
}
