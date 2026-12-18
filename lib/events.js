/**
 * Bounded in-memory event log for editor → draft deliveries.
 *
 * The log is intentionally ephemeral: a selection is useful to the current
 * browser draft, not after a DSH Host restart. Sequence numbers are global;
 * each subscriber (a browser tab's client id) keeps its own cursor, so one
 * tab acknowledging an event can never drop it for another tab.
 */
export class SelectionEvents {
  constructor({ limit = 100 } = {}) {
    this.limit = limit
    this.seq = 0
    this.events = []
    this.waiters = new Set()
    this.cursors = new Map()
  }

  publish(event) {
    const item = { ...event, seq: ++this.seq, receivedAt: Date.now() }
    this.events.push(item)
    if (this.events.length > this.limit) this.events.splice(0, this.events.length - this.limit)
    for (const wake of [...this.waiters]) wake()
    return item
  }

  cursorFor(subscriberId) {
    return this.cursors.get(subscriberId) ?? 0
  }

  /**
   * Events after the larger of the caller's own cursor and the acknowledged
   * cursor. `accept` lets the transport filter by target (clientId/workspace).
   */
  pending({ subscriberId, after = 0, accept } = {}) {
    const floor = Math.max(Number.isFinite(after) ? after : 0, this.cursorFor(subscriberId))
    return this.events.filter(event => event.seq > floor && (accept === undefined || accept(event)))
  }

  ack(subscriberId, seq) {
    if (typeof subscriberId !== 'string' || subscriberId === '') return
    if (!Number.isFinite(seq)) return
    if (seq > this.cursorFor(subscriberId)) this.cursors.set(subscriberId, seq)
  }

  async poll({ subscriberId, after = 0, waitMs = 0, signal, accept } = {}) {
    const timeout = Math.max(0, Math.min(60_000, Number(waitMs) || 0))
    const deadline = Date.now() + timeout
    while (true) {
      const pending = this.pending({ subscriberId, after, accept })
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
    this.cursors.clear()
  }
}
