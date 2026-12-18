import assert from 'node:assert/strict'
import test from 'node:test'

import { SelectionEvents } from '../lib/events.js'
import { eventAcceptor } from '../lib/event-routing.js'

test('publishes, polls, acknowledges and bounds selection events', async () => {
  const events = new SelectionEvents({ limit: 2 })
  const first = events.publish({ text: 'one' })
  assert.equal(first.seq, 1)
  assert.equal(events.pending({ subscriberId: 'a' }).length, 1)
  events.ack('a', 1)
  assert.deepEqual(events.pending({ subscriberId: 'a' }), [])

  const waiting = events.poll({ subscriberId: 'a', after: 1, waitMs: 500 })
  setTimeout(() => events.publish({ text: 'two' }), 10)
  const delivered = await waiting
  assert.equal(delivered[0].text, 'two')
  assert.equal(delivered[0].seq, 2)

  events.publish({ text: 'three' })
  events.publish({ text: 'four' })
  assert.deepEqual(events.pending({ subscriberId: 'a', after: 1 }).map(event => event.text), ['three', 'four'])
})

test('poll returns an empty list after its timeout', async () => {
  const events = new SelectionEvents()
  const started = Date.now()
  const result = await events.poll({ subscriberId: 'a', after: 0, waitMs: 20 })
  assert.deepEqual(result, [])
  assert.ok(Date.now() - started >= 10)
})

test('per-subscriber cursors and target filters isolate tabs', () => {
  const events = new SelectionEvents()
  events.publish({ absolutePath: '/a', clientId: 'tab-a', workspace: '/w' })
  events.publish({ absolutePath: '/b', clientId: 'tab-b', workspace: '/w' })
  events.publish({ absolutePath: '/c', clientId: 'tab-a', workspace: '/w' })
  const forA = event => event.clientId === undefined || event.clientId === 'tab-a'
  assert.deepEqual(events.pending({ subscriberId: 'tab-a', accept: forA }).map(event => event.absolutePath), ['/a', '/c'])
  events.ack('tab-a', 2)
  assert.deepEqual(events.pending({ subscriberId: 'tab-a', accept: forA }).map(event => event.absolutePath), ['/c'])
  assert.deepEqual(events.pending({ subscriberId: 'tab-b', accept: event => event.clientId === 'tab-b' }).map(event => event.absolutePath), ['/b'])
  assert.equal(events.cursorFor('tab-a'), 2)
  assert.equal(events.cursorFor('tab-b'), 0)
  events.ack('tab-b', 3)
  assert.deepEqual(events.pending({ subscriberId: 'tab-b' }), [])
})

test('clear drops events and subscriber cursors', () => {
  const events = new SelectionEvents()
  events.publish({ absolutePath: '/a' })
  events.ack('a', 1)
  events.clear()
  assert.deepEqual(events.pending({ subscriberId: 'a' }), [])
  assert.equal(events.cursorFor('a'), 0)
})

test('eventAcceptor targets one client and workspace, with legacy fallbacks', () => {
  const forA = eventAcceptor({ clientId: 'tab-a', workspace: '/w' })
  assert.equal(forA({ clientId: 'tab-a', workspace: '/w' }), true)
  assert.equal(forA({ clientId: 'tab-b', workspace: '/w' }), false)
  assert.equal(forA({ clientId: 'tab-a', workspace: '/other' }), false)
  assert.equal(forA({ workspace: '/w' }), true)
  assert.equal(forA({ clientId: 'tab-a' }), true)
  assert.equal(eventAcceptor()({ clientId: 'tab-b', workspace: '/other' }), false)
  assert.equal(eventAcceptor()({}), true)
})
