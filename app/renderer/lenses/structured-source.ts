import type { Opened, SourceSpan, StructuredChildren, StructuredInfo } from '../../shared/protocol'
import type { CoreClient } from '../core'
import { CoreCallError } from '../core'
import type { LensBudget } from './lens-budget'
const YAML_MAX_BYTES = 8 << 20
const YAML_BUILD_MS = 5000

export interface StructuredSource {
  info: StructuredInfo
  /** A container's children; of a value parsed from a JSON string, with its `scope`. */
  children(container: number, start: number, record?: number, scope?: SourceSpan): Promise<StructuredChildren>
  subscribe?(listener: () => void): () => void
  /** Z95: the file grew, or Retry asked again: a JSONL index goes on in the core, and is read until it's done. */
  grew?(): void
  /** Z95: a source that replaces this one (Refresh over a grown file) holds the model charge from here: this one's
   *  `dispose` leaves it. */
  handOver?(): void
  /** Z95: whether Transcript is the lens showing, which re-finishes its graph as the file grows (plan decision 12). */
  showing?(transcript: boolean): void
  dispose(): void
}
/** Z95, plan decision 12: the least time between two re-finishes of a transcript graph. */
export const FINISH_MS = 1000
/** `grown`: the document's length now, for a build that replaces one made over a shorter document (a Tree's Refresh):
 *  a new revision, over that length rather than the one at open. */
export async function prepareStructured(core: CoreClient, opened: Opened, budget: LensBudget | null, signal: AbortSignal, grown?: number): Promise<StructuredSource> {
  const view = opened.view
  if (!view) throw new Error('No active view')
  if (opened.format !== 'yaml') {
    const info = await core.call('structuredBuild', grown === undefined ? { view } : { view, fresh: true }, signal)
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, asking = false, again = false, built = info.done
    let shown = false, finishing = false, finisher: ReturnType<typeof setTimeout> | undefined, finished = -Infinity
    const listeners = new Set<() => void>()
    // A locked source, or a build that stopped short (`partial`, with its reason), never goes on.
    const over = (info: StructuredInfo) => info.status === 'locked' || info.status === 'partial' && !!info.reason
    const source: StructuredSource = { info, children: (container, start, record, scope) => core.call('structuredChildren', { ref: source.info.ref, container, start, count: 128, record, scope }, signal),
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
      // One asked while a read is out is asked again after it: that read may have been answered before the growth.
      grew() { if (info.format !== 'jsonl' || over(source.info)) return; if (asking) again = true; else if (timer === undefined) void poll() },
      showing(transcript) { shown = transcript; finish() },
      dispose() { stopped = true; clearTimeout(timer); clearTimeout(finisher); listeners.clear() } }
    /** Z95: a graph that observed records since its last finish is finished again once its index is done: while
     *  Transcript shows, at most once a second; at once if it isn't ready, so its lens can't show. Refused, it waits
     *  for Retry, which clears `memory` with the next read; any other failure, for the next growth. */
    const finish = () => {
      const t = source.info.transcript
      if (stopped || signal.aborted || finishing || finisher !== undefined || !t?.stale || !source.info.done || source.info.memory || t.ready && !shown) return
      finisher = setTimeout(() => {
        finisher = undefined; finishing = true; finished = Date.now()
        core.call('structuredTranscriptFinish', { view }, signal).then(updated => {
          if (stopped || signal.aborted) return
          source.info = updated; for (const listener of listeners) listener()
          finishing = false; finish()
        }, error => {
          finishing = false
          if (stopped || signal.aborted || !(error instanceof CoreCallError && error.code === 'Memory')) return
          source.info = { ...source.info, memory: true }; for (const listener of listeners) listener()
        })
      }, Math.max(0, finished + FINISH_MS - Date.now()))
    }
    const poll = async () => {
      timer = undefined; again = false
      if (stopped || signal.aborted) return
      asking = true
      try {
        const updated = await core.call('structuredBuild', { view }, signal)
        if (stopped || signal.aborted) return
        source.info = updated; built ||= updated.done; for (const listener of listeners) listener()
        finish()
      } catch (error) {
        if (stopped || signal.aborted) return
        // Z95: once built, a read the budget refuses is a growth it can't follow: the counts stay, and Retry asks again.
        source.info = built && error instanceof CoreCallError && error.code === 'Memory' ? { ...source.info, memory: true } : { ...source.info, status: 'locked', reason: String(error) }
        for (const listener of listeners) listener()
      } finally { asking = false }
      if (!stopped && !signal.aborted && !over(source.info) && (again || !source.info.done && !source.info.memory)) timer = setTimeout(() => { void poll() }, 200)
    }
    signal.addEventListener('abort', () => source.dispose(), { once: true })
    if (!info.done && !over(info)) timer = setTimeout(() => { void poll() }, 200)
    return source
  }
  const ref = { session: view.session, doc: opened.doc, gen: opened.gen, revision: 1 }
  const locked = (reason: string): StructuredSource => ({ info: { ref, format: 'yaml', status: 'locked', reason, done: true, problems: [] }, children: async () => ({ nodes: [] }), dispose() {} })
  const size = grown ?? opened.size
  if (size > YAML_MAX_BYTES) return locked('YAML Tree shows files up to 8 MiB')
  // Includes decoder/transport overlap, UTF-16→byte map, bounded CST/AST/projection and engine object overhead.
  if (!budget || !await budget.reserveModel(opened.gen, (64 << 20) + size * 128)) {
    // A hand-off froze the budget, not the ledger: no lock. The hand-off ends this display, whose cleanup aborts `signal`.
    if (budget?.frozen(opened.gen)) {
      if (!signal.aborted) await new Promise(done => signal.addEventListener('abort', done, { once: true }))
      throw new Error('Cancelled')
    }
    return locked('YAML Tree unavailable · memory budget is full')
  }
  // A rebuild's charge replaces the one held, which its predecessor leaves in place until the swap (`handOver`): a rebuild
  // that fails or is cancelled leaves it for the predecessor, which still shows.
  let handedOver = grown !== undefined
  if (signal.aborted) { if (!handedOver) await budget.reserveModel(opened.gen, 0); throw new Error('Cancelled') }
  let worker: Worker
  try { worker = new Worker(new URL('./yaml.worker.ts', import.meta.url), { type: 'module' }) }
  catch (error) { if (!handedOver) await budget.reserveModel(opened.gen, 0); return locked(String(error)) }
  let serial = 0
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  const dispose = () => { worker.terminate(); for (const job of pending.values()) job.reject(new Error('YAML worker disposed')); pending.clear(); if (!handedOver) void budget.reserveModel(opened.gen, 0) }
  signal.addEventListener('abort', dispose, { once: true })
  worker.onmessage = event => { const job = pending.get(event.data.id); if (!job) return; pending.delete(event.data.id); if (event.data.error) job.reject(new Error(event.data.error)); else job.resolve(event.data.result) }
  worker.onerror = event => { for (const job of pending.values()) job.reject(new Error(event.message)); pending.clear() }
  const call = <T>(method: string, params: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> => new Promise((resolve, reject) => { const id = ++serial; pending.set(id, { resolve: value => resolve(value as T), reject }); worker.postMessage({ id, method, ...params }, transfer) })
  try {
    const raw = new Uint8Array(size)
    if (!await core.call('sourceVerify', { view, start: 0, end: size }, signal)) throw new Error('Source changed; reload before viewing YAML')
    for (let start = 0; start < size; start += 65536) {
      const count = Math.min(65536, size - start), bytes = await core.call('sourceBytes', { view, start, count }, signal)
      if (bytes.length !== count) throw new Error('Source changed while reading YAML')
      raw.set(bytes, start)
    }
    if (!await core.call('sourceVerify', { view, start: 0, end: size }, signal)) throw new Error('Source changed; reload before viewing YAML')
    // A build that runs away is stopped: the worker is terminated and the Tree is locked with the reason.
    let watchdog: ReturnType<typeof setTimeout> | undefined
    const built = await Promise.race([call<Pick<StructuredInfo, 'root' | 'problems'>>('build', { bytes: raw, encoding: opened.encoding }, [raw.buffer]),
      new Promise<never>((_, reject) => { watchdog = setTimeout(() => { worker.terminate(); reject(new Error(`YAML Tree took longer than ${YAML_BUILD_MS / 1000} s to build · use Raw`)) }, YAML_BUILD_MS) })])
      .finally(() => clearTimeout(watchdog))
    if (!await core.call('sourceVerify', { view, start: 0, end: size }, signal)) throw new CoreCallError('Frozen', 'Source changed while parsing YAML; reload')
    handedOver = false // this one is the live one now
    const info: StructuredInfo = { ref, format: 'yaml', status: built.problems.some(p => p.kind === 'parse') ? 'partial' : 'ready', done: true, ...built }
    return { info, children: (container, start) => call('children', { container, start, count: 128 }), handOver: () => { handedOver = true }, dispose }
  } catch (error) { dispose(); if (!handedOver) await budget.reserveModel(opened.gen, 0); if (signal.aborted || error instanceof CoreCallError && error.code === 'Frozen') throw error; return locked(String(error)) }
}
