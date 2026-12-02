/** One lens has one copy selection epoch and one transient memory owner. */
export class SourceCopyQueue {
  private epoch = 0
  private tail = Promise.resolve()
  private active?: { controller: AbortController; token: string }
  constructor(private readonly cancelWrite: (token: string) => void) {}
  cancel(): void {
    this.epoch++
    if (this.active) { this.active.controller.abort(); this.cancelWrite(this.active.token); this.active = undefined }
  }
  /** `token` is the preload's, from `beginClipboardWrite` in the trusted Copy gesture: no other token can write. */
  run(token: string, operation: (current: () => boolean, signal: AbortSignal) => Promise<boolean>, release: () => Promise<void>): Promise<boolean> {
    this.cancel()
    const epoch = this.epoch, controller = new AbortController()
    this.active = { controller, token }
    const current = () => epoch === this.epoch && !controller.signal.aborted
    const job = this.tail.then(async () => {
      if (!current()) return false
      try { return await operation(current, controller.signal) }
      finally { this.cancelWrite(token); await release(); if (this.active?.token === token) this.active = undefined }
    })
    this.tail = job.then(() => {}, () => {})
    return job
  }
  /** `operation` after every job queued before it, as `run`'s, then `release`. It cancels none of them, and neither
   *  `cancel()` nor a later `run` drops it: a transient holder of the copy share keeps its place, never beside another. */
  hold<T>(operation: () => Promise<T>, release: () => Promise<void>): Promise<T> {
    const job = this.tail.then(async () => { try { return await operation() } finally { await release() } })
    this.tail = job.then(() => {}, () => {})
    return job
  }
}
