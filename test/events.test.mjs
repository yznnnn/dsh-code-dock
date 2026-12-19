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

test('eventAcceptor requires the client, session, workspace and generation target', () => {
  const target = { clientId: 'tab-a', workspace: '/w', sessionId: 'session-a', generation: 2 }
  const accept = eventAcceptor(target)
  assert.equal(accept({ ...target }), true)
  assert.equal(accept({ ...target, clientId: 'tab-b' }), false)
  assert.equal(accept({ ...target, workspace: '/other' }), false)
  assert.equal(accept({ ...target, sessionId: 'session-b' }), false)
  assert.equal(accept({ ...target, generation: 1 }), false)
  assert.equal(accept({ clientId: 'tab-a', workspace: '/w', generation: 2 }), false)
  assert.equal(accept({ clientId: 'tab-a', workspace: '/w', sessionId: 'session-a' }), false)
  assert.equal(eventAcceptor()({ clientId: 'tab-b', workspace: '/other' }), true)
  assert.equal(eventAcceptor()(null), false)
})

test('a selection from session A is never delivered to session B in the same workspace', () => {
  const events = new SelectionEvents()
  events.publish({ absolutePath: '/work/a.ts', clientId: 'tab-a', workspace: '/work', sessionId: 'session-a', generation: 1 })
  const acceptB = eventAcceptor({ clientId: 'tab-a', workspace: '/work', sessionId: 'session-b', generation: 1 })
  assert.deepEqual(events.pending({ subscriberId: 'tab-a:session-b', accept: acceptB }), [])
  const acceptA = eventAcceptor({ clientId: 'tab-a', workspace: '/work', sessionId: 'session-a', generation: 1 })
  assert.equal(events.pending({ subscriberId: 'tab-a:session-a', accept: acceptA }).length, 1)
})
