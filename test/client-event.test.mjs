import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function loadClient() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let registration
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value) { registration = value },
      },
    },
  })
  return registration.factory(specifier => {
    assert.equal(specifier, 'react')
    return { createElement: () => null }
  })
}

function jsonResponse(value) {
  return { ok: true, json: async () => value }
}

test('advances the cursor and does not re-insert when ack is lost', async () => {
  const { createEventClient } = loadClient()
  const requests = []
  const inserted = []
  const server = [
    { seq: 1, absolutePath: '/a', startLine: 1, endLine: 1 },
    { seq: 2, absolutePath: '/b', startLine: 1, endLine: 1 },
  ]
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    if (url.includes('/ack')) throw new Error('ack lost')
    const parsed = new URL(url, 'http://localhost')
    const after = Number(parsed.searchParams.get('after') ?? 0)
    return jsonResponse({ ok: true, events: server.filter(event => event.seq > after) })
  }
  const client = createEventClient({
    clientId: 'tab-a',
    sessionId: 'session-1',
    workspace: 'C:\\work',
    fetchImpl,
    onEvent: event => { inserted.push(event.seq); return true },
  })
  assert.equal(await client.pollOnce(), false)
  assert.equal(await client.pollOnce(), false)
  assert.deepEqual(inserted, [1, 2])
  assert.equal(client.cursor, 2)
  const eventRequests = requests.filter(request => request.url.includes('/events'))
  assert.equal(eventRequests.length, 2)
  assert.match(eventRequests[0].url, /after=0/)
  assert.match(eventRequests[1].url, /after=2/)
  assert.match(eventRequests[0].url, /clientId=tab-a/)
  assert.match(eventRequests[0].url, /workspace=C%3A%5Cwork/)
})

test('does not advance the cursor when insertion is refused, and retries the same event', async () => {
  const { createEventClient } = loadClient()
  const inserted = []
  let allow = false
  const fetchImpl = async url => {
    if (url.includes('/ack')) return jsonResponse({ ok: true })
    return jsonResponse({ ok: true, events: [{ seq: 1, absolutePath: '/a', startLine: 1, endLine: 1 }] })
  }
  const client = createEventClient({
    clientId: 'tab-a',
    sessionId: 's',
    workspace: '/w',
    fetchImpl,
    onEvent: event => { inserted.push(event.seq); return allow },
  })
  assert.equal(await client.pollOnce(), true)
  assert.equal(client.cursor, 0)
  allow = true
  assert.equal(await client.pollOnce(), false)
  assert.equal(client.cursor, 1)
  assert.deepEqual(inserted, [1, 1])
})

test('skips duplicate sequence numbers in one response', async () => {
  const { createEventClient } = loadClient()
  const inserted = []
  const fetchImpl = async url => {
    if (url.includes('/ack')) return jsonResponse({ ok: true })
    return jsonResponse({
      ok: true,
      events: [
        { seq: 1, absolutePath: '/a', startLine: 1, endLine: 1 },
        { seq: 1, absolutePath: '/a', startLine: 1, endLine: 1 },
      ],
    })
  }
  const client = createEventClient({
    clientId: 'tab-a',
    sessionId: 's',
    workspace: '/w',
    fetchImpl,
    onEvent: event => { inserted.push(event.seq); return true },
  })
  await client.pollOnce()
  assert.deepEqual(inserted, [1])
  assert.equal(client.cursor, 1)
})
