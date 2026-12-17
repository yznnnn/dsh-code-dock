/**
 * Bounded in-memory queue for editor events.
 *
 * The queue is intentionally ephemeral: a selection is useful to the current
 * browser draft, not after a DSH Host restart. Sequence numbers let the
 * browser acknowledge exactly what it inserted.
 */
export class SelectionEvents {
  constructor({ limit = 100 } = {}) {
    this.limit = limit
    this.seq = 0
    this.acked = 0
    this.events = []
    this.waiters = new Set()
  }

  publish(event) {
    const item = { ...event, seq: ++this.seq, receivedAt: Date.now() }
    this.events.push(item)
    if (this.events.length > this.limit) this.events.splice(0, this.events.length - this.limit)
    for (const wake of [...this.waiters]) wake()
    return item
  }

  pending(after = 0) {
    const floor = Math.max(Number.isFinite(after) ? after : 0, this.acked)
    return this.events.filter(event => event.seq > floor)
  }

  ack(seq) {
    if (!Number.isFinite(seq)) return
    this.acked = Math.max(this.acked, seq)
    this.events = this.events.filter(event => event.seq > this.acked)
  }

  async poll(after = 0, waitMs = 0, signal) {
    const timeout = Math.max(0, Math.min(60_000, Number(waitMs) || 0))
    const deadline = Date.now() + timeout
    while (true) {
      const pending = this.pending(after)
      if (pending.length > 0) return pending
      if (signal?.aborted || timeout === 0) return []
      const remaining = deadline - Date.now()
      if (remaining <= 0) return []
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer)
          this.waiters.delete(done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, remaining)
        this.waiters.add(done)
        signal?.addEventListener('abort', done, { once: true })
      })
    }
  }

  clear() {
    this.events = []
    this.acked = this.seq
  }
}
