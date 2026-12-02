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
  /** `token` is the preload's, from `beginClipboardWrite` in the trusted Copy gesture: no other token can write.
   *  `dropped` runs in the cancel that drops this job while it still waits for its turn. */
  run(token: string, operation: (current: () => boolean, signal: AbortSignal) => Promise<boolean>, release: () => Promise<void>, dropped?: () => void): Promise<boolean> {
    this.cancel()
    const epoch = this.epoch, controller = new AbortController()
    let started = false
    this.active = { controller, token }
    controller.signal.addEventListener('abort', () => { if (!started) dropped?.() })
    const current = () => epoch === this.epoch && !controller.signal.aborted
    const job = this.tail.then(async () => {
      if (!current()) return false
      started = true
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
  /** As `hold`, for a holder whose charge outlasts `operation` (a print, through its dialog): its turn ends once the
   *  `release` of what `operation` returned has run. An `operation` that throws has given back what it took itself,
   *  as print's does. */
  holdUntilReleased<T extends { release(): Promise<void> }>(operation: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.hold(async () => {
        const held = await operation()
        await new Promise<void>(released => resolve({ ...held, release: () => held.release().finally(released) }))
      }, async () => {}).catch(reject)
    })
  }
}
