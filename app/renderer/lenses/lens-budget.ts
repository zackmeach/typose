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
  /** The hand-off plans still out, by epoch (`reloadReservation`, until `end`): what a share asked for meanwhile waits on,
   *  and what settles that. */
  private readonly plans = new Map<number, { ended: Promise<void>; settle: () => void }>()
  /** Grants stay frozen while any hand-off's plan is out, not only the latest one's. */
  private get transitioning(): boolean { return this.plans.size > 0 }
  /** Raw's requests with no answer yet. One still queued behind a share that waits would wait too, and Raw's rows with it. */
  private readonly rawAsked = new Set<(granted: boolean) => void>()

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

  /** A hand-off froze grants (`reloadReservation`), or this generation's budget is gone, which refuses without the ledger. */
  frozen(generation: number): boolean {
    return this.transitioning || !this.current(generation)
  }

  get rawReserved(): number {
    return this.raw
  }

  get retiredTreeMax(): number {
    return this.treeMax
  }

  snapshot() {
    return { generation: this.generation, raw: this.raw, rendered: this.rendered, grid: this.grid, ...(this.search ? { search: this.search } : {}), ...(this.copy ? { copy: this.copy } : {}), ...(this.model ? { model: this.model } : {}), retired: 2 * this.treeMax, total: this.held }
  }

  /** The one share a hand-off's freeze refuses: Raw loads no rows until it has an answer, shows what its held share covers
   *  on a refusal, and sizes itself again when the hand-off fails (`resumeReservation`). */
  reserveRaw(generation: number, bytes: number): Promise<boolean> {
    if (this.transitioning) return Promise.resolve(false)
    return new Promise(answer => {
      this.rawAsked.add(answer)
      void this.change(generation, 'raw', bytes).then(granted => { this.rawAsked.delete(answer); answer(granted) })
    })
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
  /** One print's own charge, from its first reservation to its `release`: the function sets it to `bytes`. It is added to
   *  the worker models' share, as each worker's is, so neither a copy nor a second print, begun while a cancelled one
   *  still finishes, can overwrite it. */
  printCharge(generation: number): (bytes: number) => Promise<boolean> {
    let held = 0
    return async bytes => {
      const granted = await this.growModel(generation, bytes - held)
      if (granted) held = bytes
      return granted
    }
  }

  /** A retained tree keeps its image leases when the lens switch asks for its base allowance again. */
  ensureRendered(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'rendered-min', bytes)
  }

  /** Image leases grow serially, so simultaneous metadata replies cannot overwrite one another's charge. */
  growRendered(generation: number, bytes: number): Promise<boolean> {
    return this.change(generation, 'rendered-add', bytes)
  }

  /** Freeze grants before the handoff snapshot: a late image grant must not allocate an uncounted retired Blob. What is
   *  asked for, or given back, meanwhile waits for the hand-off's end (`change`). */
  reloadReservation(raw: number): ReloadReservation {
    this.epoch++
    let settle = (): void => {}
    const ended = new Promise<void>(done => { settle = done })
    this.plans.set(this.epoch, { ended, settle })
    for (const answer of this.rawAsked) answer(false)
    const retiredTreeMax = Math.max(this.treeMax, this.rendered + this.grid + this.search + this.copy + this.model)
    return { generation: this.generation, epoch: this.epoch, raw, retiredTreeMax, bytes: raw + 2 * retiredTreeMax }
  }

  /** A refused handoff keeps the old generation usable: what waited for its end is asked of the ledger now. Another
   *  hand-off's plan still out keeps grants frozen. */
  cancelTransition(plan: ReloadReservation): void {
    if (this.current(plan.generation)) this.end(plan.epoch)
  }

  /** The one way out of `plans`: what waits on a plan goes on as it leaves. (`change` would spin on a settled one left in.) */
  private end(epoch: number): void {
    const plan = this.plans.get(epoch)
    this.plans.delete(epoch)
    plan?.settle()
  }

  /** The core's Reload already reserved `held`. Older queued work cannot update this generation's shares. */
  adopt(generation: number, held: number, plan: ReloadReservation, view?: ViewRef): boolean {
    if (!this.current(plan.generation) || plan.epoch !== this.epoch || generation <= this.generation) return false
    this.epoch++
    for (const epoch of this.plans.keys()) this.end(epoch)
    this.generation = generation
    this.view = view
    this.raw = plan.raw
    this.rendered = 0
    this.grid = 0
    this.search = 0
    this.copy = 0
    this.model = 0
    this.treeMax = plan.retiredTreeMax
    this.held = held
    this.serial = Promise.resolve()
    return true
  }

  invalidate(): void {
    this.active = false
    this.epoch++
    for (const epoch of this.plans.keys()) this.end(epoch)
  }

  /** False when the ledger refuses, or the generation is gone. A hand-off's freeze refuses nothing but Raw's share: any
   *  other change asked for in it, or whose answer came in it, is asked when it ends (a grant that came in it is held,
   *  so what the core holds already isn't asked for again). */
  private change(generation: number, share: 'raw' | 'rendered' | 'rendered-min' | 'rendered-add' | 'grid' | 'search' | 'copy' | 'model-add', bytes: number): Promise<boolean> {
    const changed = this.serial.then(async () => {
      while (this.current(generation)) {
        const [out] = this.plans.values()
        if (out && share === 'raw') return false
        if (out) { await out.ended; continue }
        const epoch = this.epoch
        const raw = share === 'raw' ? bytes : this.raw
        const rendered = share === 'rendered' ? bytes : share === 'rendered-min' ? Math.max(this.rendered, bytes) : share === 'rendered-add' ? this.rendered + bytes : this.rendered
        const grid = share === 'grid' ? Math.max(this.grid, bytes) : this.grid
        const search = share === 'search' ? bytes : this.search
        const copy = share === 'copy' ? bytes : this.copy
        const model = share === 'model-add' ? this.model + bytes : this.model
        const total = raw + rendered + grid + search + copy + model + 2 * this.treeMax
        const granted = total === this.held || await this.core.call('reserve', this.view ? { view: this.view, bytes: total } : { doc: this.doc, gen: generation, bytes: total }).catch(() => false)
        // A hand-off began while the core answered: what it granted, it holds, whatever is asked next. Raw applies a
        // shrink before asking for it, so a granted one is its share now.
        if (epoch !== this.epoch) {
          if (granted && this.current(generation)) { this.held = total; if (share === 'raw' && raw < this.raw) this.raw = raw }
          continue
        }
        if (!granted) return false
        this.raw = raw
        this.rendered = rendered
        this.grid = grid
        this.search = search
        this.copy = copy
        this.model = model
        this.held = total
        return true
      }
      return false
    })
    this.serial = changed.then(() => {})
    return changed
  }
}
