import type { ImageRef, Opened, PreparedImage } from '../../shared/protocol'
import { type CoreClient, CoreCallError } from '../core'
import type { LensBudget } from './lens-budget'

const CHUNK = 256 << 10
const MAX_FILE = 8 << 20
const MAX_PIXELS = 16_777_216
/** Kept in sync with md.rs's generated image-label allowance. */
const REASON_UNITS = 256

interface ImageSlot {
  node: HTMLElement
  src: string
  /** An embedded image's source span (`data-embedded`), which the core reads instead of a URL. */
  span?: { start: number; end: number }
  alt: string
  near: boolean
  status: 'waiting' | 'loading' | 'shown' | 'refused'
  reserved: number
  image?: HTMLImageElement
  url?: string
  /** The PNG behind `url`, which that URL already keeps alive: Rendered's menu copies and saves it. */
  blob?: Blob
}

/** Encoded host backing, wire, received chunks, Blob storage and decoder input; two bitmap/cache copies. */
const imageCharge = (image: Pick<PreparedImage, 'encodedBytes' | 'pixelBytes'>): number =>
  5 * image.encodedBytes + 2 * image.pixelBytes

/** A generation's images in Rendered, or one Transcript page's. Loaded blobs and their allowance stay with its retained
 *  Rendered tree, or with its page. */
export class RenderedImages {
  private readonly slots = new Map<HTMLElement, ImageSlot>()
  private readonly active = new Map<AbortController, Promise<void>>()
  private readonly observer: IntersectionObserver
  private paused = false
  private stopped = false
  /** Rendered's images take the keyboard, for their menu; a Transcript page's don't. */
  focusable = false

  constructor(
    scroller: HTMLElement,
    private readonly core: CoreClient,
    private readonly opened: Opened,
    private readonly budget: LensBudget | undefined,
    private readonly onFrozen: (why: string) => void,
    /** Where a loaded image's allowance is charged: the generation's Rendered share, or a Transcript page's. */
    private readonly grow = (bytes: number): Promise<boolean> => budget?.growRendered(opened.gen, bytes) ?? Promise.resolve(false)
  ) {
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const slot = this.slots.get(entry.target as HTMLElement)
        if (slot) slot.near = entry.isIntersecting
      }
      this.pump()
    }, { root: scroller, rootMargin: '600px 0px' })
  }

  add(node: HTMLElement): void {
    const src = node.getAttribute('data-src') ?? ''
    const alt = node.getAttribute('data-alt') ?? ''
    const [start, end] = (/^(\d+),(\d+)$/.exec(node.getAttribute('data-embedded') ?? '') ?? []).slice(1).map(Number)
    const span = Number.isSafeInteger(start) && Number.isSafeInteger(end) ? { start, end } : undefined
    const slot: ImageSlot = { node, src, span, alt, near: false, status: 'waiting', reserved: 0 }
    this.slots.set(node, slot)
    this.label(slot, 'Image not loaded')
    if (span) return this.observer.observe(node)
    if (!src) return this.refuse(slot, 'Unsupported image target')
    if (/^https?:/i.test(src.trim())) return this.refuse(slot, 'Remote image not loaded')
    this.observer.observe(node)
  }

  /** A shown image: its element, its PNG, and its source when it's a local file's (an embedded image has none). */
  shown(node: Element): { image: HTMLImageElement; blob: Blob; src?: string; alt: string } | undefined {
    const slot = this.slots.get(node as HTMLElement)
    if (slot?.status !== 'shown' || !slot.image || !slot.blob) return
    return { image: slot.image, blob: slot.blob, ...(slot.span ? {} : { src: slot.src }), alt: slot.alt }
  }

  pause(): void {
    this.paused = true
    this.observer.disconnect()
    // At most two already activated loads finish into the retained hidden tree. Reusing them avoids allocating
    // another Blob/bitmap on every lens switch while the old objects await collection.
    for (const slot of this.slots.values()) slot.near = false
  }

  resume(): void {
    this.paused = false
    for (const slot of this.slots.values()) if (slot.status === 'waiting') this.observer.observe(slot.node)
    this.pump()
  }

  /** Settles once every load it started has. A load settles only after the core's reply and its image's release, so
   *  the document's two core image slots are free again by then. */
  dispose(): Promise<unknown> {
    this.stopped = true
    this.observer.disconnect()
    for (const abort of this.active.keys()) abort.abort()
    for (const slot of this.slots.values()) {
      slot.image?.removeAttribute('src')
      if (slot.url) URL.revokeObjectURL(slot.url)
      slot.image?.remove()
    }
    this.slots.clear()
    return Promise.allSettled(this.active.values())
  }

  private label(slot: ImageSlot, reason: string): void {
    slot.node.textContent = `${slot.alt || 'Image'} · ${reason.slice(0, REASON_UNITS)}`
  }

  private refuse(slot: ImageSlot, reason: string): void {
    slot.status = 'refused'
    this.observer.unobserve(slot.node)
    this.label(slot, reason)
  }

  private pump(): void {
    if (this.stopped || this.paused) return
    for (const slot of this.slots.values()) {
      if (this.active.size >= 2) return
      if (!slot.near || slot.status !== 'waiting') continue
      slot.status = 'loading'
      this.observer.unobserve(slot.node)
      const abort = new AbortController()
      this.active.set(abort, this.load(slot, abort).finally(() => {
        this.active.delete(abort)
        this.pump()
      }))
    }
  }

  private refIsCurrent(ref: ImageRef): boolean {
    return !!this.budget && !!ref && ref.session === this.budget.session && ref.doc === this.opened.doc && ref.gen === this.opened.gen && Number.isSafeInteger(ref.id) && ref.id >= 1
  }

  private valid(image: PreparedImage): boolean {
    const { width, height, encodedBytes, pixelBytes } = image
    return this.refIsCurrent(image.ref) && Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 &&
      width * height <= MAX_PIXELS && Number.isSafeInteger(encodedBytes) && encodedBytes > 0 && encodedBytes <= MAX_FILE && pixelBytes === 4 * width * height
  }

  private async release(ref: ImageRef): Promise<void> {
    if (!this.refIsCurrent(ref)) return
    await this.core.call('releaseImage', { doc: this.opened.doc, gen: this.opened.gen, ref }).catch(() => {})
  }

  private async load(slot: ImageSlot, abort: AbortController): Promise<void> {
    let ref: ImageRef | undefined
    try {
      const { doc, gen } = this.opened
      const image = await this.core.call('prepareImage', slot.span ? { doc, gen, span: slot.span } : { doc, gen, src: slot.src }, abort.signal)
      ref = image.ref
      if (this.stopped) return
      if (!this.valid(image)) throw new Error('Invalid image resource')
      const charge = imageCharge(image)
      if (!this.budget || !await this.grow(Math.max(0, charge - slot.reserved)))
        throw new Error('Memory budget is full')
      slot.reserved = Math.max(slot.reserved, charge)
      if (this.stopped) return
      // One bounded chunk in flight per image. No file URL or source bytes reach the DOM.
      const chunks: BlobPart[] = []
      for (let offset = 0; offset < image.encodedBytes;) {
        const bytes = await this.core.call('imageChunk', { doc: this.opened.doc, gen: this.opened.gen, ref, offset }, abort.signal)
        if (this.stopped) return
        if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer) || bytes.length !== Math.min(CHUNK, image.encodedBytes - offset))
          throw new Error('Invalid image chunk')
        chunks.push(bytes as Uint8Array<ArrayBuffer>)
        offset += bytes.length
      }
      const blob = new Blob(chunks, { type: 'image/png' })
      await this.release(ref)
      ref = undefined
      if (this.stopped) return
      const img = document.createElement('img')
      slot.image = img
      img.alt = slot.alt
      if (this.focusable) {
        img.tabIndex = 0
        if (!slot.alt) img.setAttribute('aria-label', 'Image') // focusable, so not decorative: it needs a name
      }
      img.width = image.width
      img.height = image.height
      img.decoding = 'async'
      slot.blob = blob
      slot.url = URL.createObjectURL(blob)
      img.src = slot.url
      await img.decode()
      if (this.stopped) return
      slot.node.replaceChildren(img)
      slot.node.dataset.loaded = '1'
      slot.status = 'shown'
    } catch (e) {
      if (this.stopped) return
      if (e instanceof CoreCallError && e.code === 'Frozen') this.onFrozen(e.message)
      if (slot.url) {
        slot.image?.removeAttribute('src')
        URL.revokeObjectURL(slot.url)
        slot.url = undefined
        slot.blob = undefined
      }
      const reason = e instanceof CoreCallError && e.code === 'Memory' ? 'Memory budget is full' : e instanceof Error ? e.message.replace(/^refused: /, '') : 'Image could not be loaded'
      this.refuse(slot, reason)
    } finally {
      if (ref) await this.release(ref)
    }
  }
}
