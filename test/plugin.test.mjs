import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'

test('host plugin registers its authenticated routes and reports a stopped state', async () => {
  const routes = new Map()
  const cleanups = []
  const connection = {
    fetch: {
      register(route) {
        routes.set(route.path, route)
        return async () => {}
      },
    },
  }
  const tools = []
  const ctx = {
    connection,
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {}
      },
    },
    effect(callback) {
      const cleanup = callback()
      cleanups.push(cleanup)
    },
    get(name) { return this[name] },
  }
  apply(ctx, { version: '4.151.0', installDir: path.join(os.tmpdir(), 'dsh-code-server-test') })
  for (const route of ['status', 'open', 'open-at', 'follow', 'stop', 'events', 'ack']) {
    assert.ok(routes.has(`/api/dsh-code-server/${route}`), route)
  }
  const response = await routes.get('/api/dsh-code-server/status').fetch(new Request('http://localhost/api/dsh-code-server/status'))
  const data = await response.json()
  assert.equal(response.status, 200)
  assert.equal(data.phase, 'stopped')
  assert.equal(data.version, '4.151.0')
  assert.equal(data.follow, true)
  assert.equal(data.tool, true)
  const followGet = await routes.get('/api/dsh-code-server/follow').fetch(new Request('http://localhost/api/dsh-code-server/follow'))
  assert.deepEqual(await followGet.json(), { ok: true, follow: true })
  const followPost = await routes.get('/api/dsh-code-server/follow').fetch(new Request('http://localhost/api/dsh-code-server/follow', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  }))
  assert.deepEqual(await followPost.json(), { ok: true, follow: false })
  assert.equal(tools.length, 9)
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'code_server_context',
    'code_server_definition',
    'code_server_format',
    'code_server_open',
    'code_server_organize_imports',
    'code_server_references',
    'code_server_rename',
    'code_server_symbols',
    'code_server_terminal',
  ])
  for (const cleanup of cleanups) await cleanup?.()
})
