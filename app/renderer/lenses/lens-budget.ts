/** One document's share of the core's renderer reservation. Raw and retained Rendered trees coexist. */
import type { ViewRef } from '../../shared/protocol'

interface ReserveCore {
  call(method: 'reserve', params: { view: ViewRef; bytes: number } | { doc: number; gen: number; bytes: number }): Promise<boolean>
}

export interface ReloadReservation {
  generation: number
  epoch: number
  raw: number
  retiredTreeMax: number
  bytes: number
}

export class LensBudget {
  private active = true
  private epoch = 0
  private serial = Promise.resolve()
  private rendered = 0
  private grid = 0
  private search = 0
  private copy = 0
  private model = 0
  /** A diagram's drawing process while it draws (`growTransit`), and what came back of it while grants were frozen. */
  private transit = 0
  private owed = 0
  /** Epochs of the hand-off plans still out (`reloadReservation`, until `cancelTransition` or `adopt`). */
  private readonly plans = new Set<number>()
  /** Grants stay frozen while any hand-off's plan is out, not only the latest one's. */
  private get transitioning(): boolean { return this.plans.size > 0 }

  constructor(
    private readonly core: ReserveCore,
    readonly session: number,
    readonly doc: number,
    private generation: number,
    private raw: number,
    private held: number,
    private treeMax = 0,
    private view?: ViewRef
  ) {}

  current(generation: number): boolean {
    return this.active && this.generation === generation
  }

  /** A hand-off froze grants (`reloadReservation`), or this generation's budget is gone: its refusal isn't the ledger's. */
  frozen(generation: number): boolean {
    return this.transitioning || !this.current(generation)
  }

  get rawReserved(): number {
    return this.raw
  }

  get retiredTreeMax(): number {
    return this.treeMax
  }

  /** The shares, and their `total`: what is held less a diagram's transit, which the drawing process gives back on its own
   *  and nothing that retires, moves or reserves this budget again may carry. */
  snapshot() {
    return { generation: this.generation, raw: this.raw, rendered: this.rendered, grid: this.grid, ...(this.search ? { search: this.search } : {}), ...(this.copy ? { copy: this.copy } : {}), ...(this.model ? { model: this.model } : {}), retired: 2 * this.treeMax, total: this.held - this.transit }
  }

  reserveRaw(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'raw', bytes)
  }

  reserveRendered(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'rendered', bytes)
  }

  /** Grid's bounded peak also pays its detached DOM across Raw/Grid switches on this exact view. */
  reserveGrid(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'grid', bytes)
  }

  /** Active query projection, bounded locators and the current highlight/excerpt. */
  reserveSearch(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'search', bytes)
  }

  /** Transient copy buffers are charged independently and released when the copy job settles. */
  reserveCopy(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'copy', bytes)
  }
  /** Worker-owned CST/source maps have a separate lifetime from mounted/retired lens DOM. Each worker adds its own and
   *  gives it back (negative `bytes`): a Tree's rebuild (Z95) is charged beside the one it replaces until the swap. */
  growModel(generation: number, bytes: number): Promise<boolean> { return this.change(generation, 'model-add', bytes) }

  /** A retained tree keeps its image leases when the lens switch asks for its base allowance again. */
  ensureRendered(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'rendered-min', bytes)
  }

  /** Image leases grow serially, so simultaneous metadata replies cannot overwrite one another's charge. */
  growRendered(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'rendered-add', bytes)
  }

  /** A diagram's drawing process while it draws (mermaid/diagram.ts): paid beside the shares, but neither retired
   *  (`snapshot`, its total too) nor carried into a reload (`reloadReservation`), and given back on its own (negative `bytes`). What
   *  comes back while a hand-off has grants frozen is given back if that hand-off fails; one that succeeds starts without it. */
  growTransit(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'transit-add', bytes).then(granted => {
      if (!granted && bytes < 0 && this.current(generation)) this.owed -= bytes
      return granted
    })
  }

  /** Freeze grants before the handoff snapshot: a late image grant must not allocate an uncounted retired Blob. */
  reloadReservation(raw: number): ReloadReservation {
    this.epoch++
    this.plans.add(this.epoch)
    this.serial = Promise.resolve()
    const retiredTreeMax = Math.max(this.treeMax, this.rendered + this.grid + this.search + this.copy + this.model)
    return { generation: this.generation, epoch: this.epoch, raw, retiredTreeMax, bytes: raw + 2 * retiredTreeMax }
  }

  /** A refused handoff keeps the old generation usable, without reviving any pre-snapshot grants. Another hand-off's
   *  plan still out keeps grants frozen. */
  cancelTransition(plan: ReloadReservation): void {
    if (this.current(plan.generation)) this.plans.delete(plan.epoch)
    if (this.owed && !this.transitioning) {
      const owed = this.owed
      this.owed = 0
      void this.growTransit(this.generation, -owed)
    }
  }

  /** The core's Reload already reserved `held`. Older queued work cannot update this generation's shares. */
  adopt(generation: number, held: number, plan: ReloadReservation, view?: ViewRef): boolean {
    if (!this.current(plan.generation) || plan.epoch !== this.epoch || generation <= this.generation) return false
    this.epoch++
    this.plans.clear()
    this.generation = generation
    this.view = view
    this.raw = plan.raw
    this.rendered = 0
    this.grid = 0
    this.search = 0
    this.copy = 0
    this.model = 0
    this.transit = 0
    this.owed = 0
    this.treeMax = plan.retiredTreeMax
    this.held = held
    this.serial = Promise.resolve()
    return true
  }

  invalidate(): void {
    this.active = false
    this.epoch++
  }

  private change(generation: number, share: 'raw' | 'rendered' | 'rendered-min' | 'rendered-add' | 'grid' | 'search' | 'copy' | 'model-add' | 'transit-add', bytes: number): Promise<boolean> {
    const epoch = this.epoch
    const changed = this.serial.then(async () => {
      if (this.transitioning || !this.current(generation) || epoch !== this.epoch) return false
      const raw = share === 'raw' ? bytes : this.raw
      const rendered = share === 'rendered' ? bytes : share === 'rendered-min' ? Math.max(this.rendered, bytes) : share === 'rendered-add' ? this.rendered + bytes : this.rendered
      const grid = share === 'grid' ? Math.max(this.grid, bytes) : this.grid
      const search = share === 'search' ? bytes : this.search
      const copy = share === 'copy' ? bytes : this.copy
      const model = share === 'model-add' ? this.model + bytes : this.model
      const transit = share === 'transit-add' ? this.transit + bytes : this.transit
      const total = raw + rendered + grid + search + copy + model + transit + 2 * this.treeMax
      const granted = total === this.held || await this.core.call('reserve', this.view ? { view: this.view, bytes: total } : { doc: this.doc, gen: generation, bytes: total }).catch(() => false)
      if (!granted || this.transitioning || !this.current(generation) || epoch !== this.epoch) return false
      this.raw = raw
      this.rendered = rendered
      this.grid = grid
      this.search = search
      this.copy = copy
      this.model = model
      this.transit = transit
      this.held = total
      return true
    })
    this.serial = changed.then(() => {})
    return changed
  }
}
