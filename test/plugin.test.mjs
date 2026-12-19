import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply, Config } from '../index.js'
import { normalizeConfig } from '../lib/config.js'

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
  for (const route of ['status', 'open', 'open-at', 'follow', 'capabilities', 'stop', 'events', 'ack']) {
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
  assert.equal(tools.length, 5)
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'code_server_context',
    'code_server_definition',
    'code_server_open',
    'code_server_references',
    'code_server_symbols',
  ])
  for (const cleanup of cleanups) await cleanup?.()
})

test('default configuration is read-only and enables high-impact tools explicitly', () => {
  assert.equal(Config['~standard'].vendor, 'schemastery')
  const defaults = Config['~standard'].validate({})
  assert.equal(defaults.issues, undefined)
  assert.equal(defaults.value.allowFileEdits, false)
  assert.equal(defaults.value.allowTerminal, false)
  assert.equal(defaults.value.requestTimeoutMs, 30_000)
  const enabled = Config['~standard'].validate({ allowFileEdits: true, allowTerminal: true })
  assert.equal(enabled.issues, undefined)
  assert.equal(enabled.value.allowFileEdits, true)
  assert.equal(enabled.value.allowTerminal, true)
  assert.ok(Config['~standard'].validate({ allowTerminal: 'yes' }).issues)
  assert.throws(() => normalizeConfig({ typo: true }), /Unknown config field: typo/)
})

test('enabling file edits and terminal registers all nine tools', async () => {
  const routes = new Map()
  const cleanups = []
  const tools = []
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => {} } } },
    tools: { register(tool) { tools.push(tool); return () => {} } },
    effect(callback) { const cleanup = callback(); cleanups.push(cleanup) },
    get(name) { return this[name] },
  }
  apply(ctx, {
    version: '4.151.0',
    installDir: path.join(os.tmpdir(), 'dsh-code-server-test-enabled'),
    allowFileEdits: true,
    allowTerminal: true,
  })
  assert.equal(tools.length, 9)
  for (const name of ['code_server_format', 'code_server_rename', 'code_server_organize_imports', 'code_server_terminal']) {
    assert.ok(tools.some(tool => tool.name === name), name)
  }
  for (const cleanup of cleanups) await cleanup?.()
})

test('the session capabilities route toggles high-impact tools at runtime', async () => {
  const routes = new Map()
  const cleanups = []
  const tools = []
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => {} } } },
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {
          const index = tools.indexOf(tool)
          if (index >= 0) tools.splice(index, 1)
        }
      },
    },
    effect(callback) { const cleanup = callback(); cleanups.push(cleanup) },
    get(name) { return this[name] },
  }
  apply(ctx, { version: '4.151.0', installDir: path.join(os.tmpdir(), 'dsh-code-server-test-capabilities') })
  assert.equal(tools.length, 5)
  const capabilities = routes.get('/api/dsh-code-server/capabilities')
  const post = body => capabilities.fetch(new Request('http://localhost/api/dsh-code-server/capabilities', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))

  let response = await post({ allowFileEdits: true })
  let data = await response.json()
  assert.equal(response.status, 200)
  assert.equal(data.capabilities.allowFileEdits, true)
  assert.equal(data.capabilities.allowTerminal, false)
  assert.equal(tools.length, 8)
  assert.ok(tools.some(tool => tool.name === 'code_server_format'))
  assert.ok(!tools.some(tool => tool.name === 'code_server_terminal'))

  response = await post({ allowTerminal: true })
  data = await response.json()
  assert.equal(data.capabilities.allowTerminal, true)
  assert.equal(tools.length, 9)
  const status = await routes.get('/api/dsh-code-server/status').fetch(new Request('http://localhost/api/dsh-code-server/status'))
  const statusData = await status.json()
  assert.equal(statusData.capabilities.allowTerminal, true)
  assert.equal(statusData.tools.length, 9)

  response = await post({ allowFileEdits: false, allowTerminal: false })
  data = await response.json()
  assert.equal(data.capabilities.allowFileEdits, false)
  assert.equal(data.capabilities.allowTerminal, false)
  assert.equal(tools.length, 5)
  assert.equal((await post({ allowTerminal: 'yes' })).status, 400)
  for (const cleanup of cleanups) await cleanup?.()
  assert.equal(tools.length, 0)
})
