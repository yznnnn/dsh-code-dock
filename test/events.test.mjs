import assert from 'node:assert/strict'
import test from 'node:test'

import { SelectionEvents } from '../lib/events.js'

test('publishes, polls, acknowledges and bounds selection events', async () => {
  const events = new SelectionEvents({ limit: 2 })
  const first = events.publish({ text: 'one' })
  assert.equal(first.seq, 1)
  assert.equal(events.pending(0).length, 1)
  events.ack(1)
  assert.deepEqual(events.pending(0), [])

  const waiting = events.poll(1, 500)
  setTimeout(() => events.publish({ text: 'two' }), 10)
  const delivered = await waiting
  assert.equal(delivered[0].text, 'two')
  assert.equal(delivered[0].seq, 2)

  events.publish({ text: 'three' })
  events.publish({ text: 'four' })
  assert.deepEqual(events.pending(1).map(event => event.text), ['three', 'four'])
})

test('poll returns an empty list after its timeout', async () => {
  const events = new SelectionEvents()
  const started = Date.now()
  const result = await events.poll(0, 20)
  assert.deepEqual(result, [])
  assert.ok(Date.now() - started >= 10)
})
