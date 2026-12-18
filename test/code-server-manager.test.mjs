import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { createCodeServerManager } from '../lib/code-server-manager.js'

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.pid = 4242
  child.kill = () => {}
  return child
}

function fixture(overrides = {}) {
  const spawns = []
  const gateways = []
  const provisionCalls = []
  const ports = [4001, 4002, 4003, 4004, 4005, 4006]
  const provisioner = {
    async provision(options) {
      provisionCalls.push(options)
      options.onProgress?.('preparing code-server')
      options.log?.('prepared')
      return { root: '/fake/code-server', node: '/fake/node', userDataDir: '/fake/user-data', extensionsDir: '/fake/extensions' }
    },
  }
  const manager = createCodeServerManager({
    version: '4.151.0',
    provisioner,
    gatewayToken: 'gateway-token',
    bridgeToken: 'bridge-token',
    onEvent: async () => {},
    gatewayFactory: async options => {
      gateways.push(options)
      return { origin: `http://127.0.0.1:${options.upstreamPort}`, close: async () => { options.closed = true } }
    },
    spawnImpl: (command, args, options) => {
      const child = fakeChild()
      spawns.push({ command, args, options, child })
      return child
    },
    getPort: async () => ports.shift(),
    kill: async child => {
      if (child !== undefined && child.exitCode === null) {
        child.exitCode = 0
        child.emit('exit', 0, null)
      }
    },
    fetchImpl: async () => ({ ok: true }),
    createToken: () => 'control-token',
    healthTimeoutMs: 500,
    healthPollMs: 5,
    ...overrides,
  })
  return { manager, spawns, gateways, provisionCalls, provisioner }
}

test('open starts one shared process and reuses it for the same workspace', async () => {
  const { manager, spawns, gateways, provisionCalls } = fixture()
  const [first, second] = await Promise.all([manager.open('/work'), manager.open('/work')])
  assert.equal(spawns.length, 1)
  assert.equal(gateways.length, 1)
  assert.equal(provisionCalls.length, 1)
  assert.equal(first.phase, 'running')
  assert.equal(second.phase, 'running')
  assert.equal(manager.status().phase, 'running')
  assert.equal(manager.status().generation, 1)
  assert.match(manager.status().url, /\/g\/gateway-token\/\?folder=%2Fwork$/)
  const spawn = spawns[0]
  assert.equal(spawn.command, '/fake/node')
  assert.equal(spawn.args[0], '/fake/code-server')
  assert.equal(spawn.args[2], '127.0.0.1:4001')
  assert.equal(spawn.args.at(-1), '/work')
  assert.equal(spawn.options.cwd, '/work')
  assert.equal(spawn.options.env.DSH_CODE_SERVER_EVENT_URL, 'http://127.0.0.1:4001/bridge/bridge-token')
  assert.equal(spawn.options.env.DSH_CODE_SERVER_CONTROL_PORT, '4002')
  assert.equal(spawn.options.env.DSH_CODE_SERVER_CONTROL_TOKEN, 'control-token')
  assert.equal(gateways[0].token, 'gateway-token')
  assert.equal(gateways[0].bridgeToken, 'bridge-token')
  assert.equal(gateways[0].upstreamPort, 4001)
  const again = await manager.open('/work')
  assert.equal(again.phase, 'running')
  assert.equal(spawns.length, 1)
  await manager.stop()
})

test('opening another workspace stops the previous process and starts a new generation', async () => {
  const { manager, spawns, gateways } = fixture()
  await manager.open('/work-a')
  const firstGateway = gateways[0]
  const second = await manager.open('/work-b')
  assert.equal(spawns.length, 2)
  assert.equal(spawns[0].child.exitCode, 0)
  assert.equal(firstGateway.closed, true)
  assert.equal(second.phase, 'running')
  assert.equal(second.workspace, '/work-b')
  assert.equal(second.generation, 2)
  assert.equal(gateways[1].upstreamPort, 4003)
  await manager.stop()
  assert.equal(manager.status().phase, 'stopped')
  assert.equal(manager.status().generation, 2)
})

test('a failed start leaves an error snapshot and a later open can retry', async () => {
  let fail = true
  const { manager, spawns } = fixture({
    provisioner: {
      async provision() {
        if (fail) throw new Error('download failed')
        return { root: '/fake/root', node: '/fake/node', userDataDir: 'u', extensionsDir: 'e' }
      },
    },
  })
  await assert.rejects(manager.open('/work'), /download failed/)
  assert.equal(manager.status().phase, 'error')
  assert.equal(manager.status().error, 'download failed')
  fail = false
  const result = await manager.open('/work')
  assert.equal(result.phase, 'running')
  assert.equal(spawns.length, 1)
  await manager.stop()
})

test('health check failure kills the child, closes the gateway and records the error', async () => {
  const { manager, spawns, gateways } = fixture({
    fetchImpl: async () => { throw new Error('not listening') },
    healthTimeoutMs: 20,
    healthPollMs: 2,
  })
  await assert.rejects(manager.open('/work'), /did not become ready/)
  assert.equal(manager.status().phase, 'error')
  assert.match(manager.status().error, /did not become ready/)
  assert.equal(spawns[0].child.exitCode, 0)
  assert.equal(gateways[0].closed, true)
  assert.equal(manager.status().url, undefined)
  await manager.stop()
  assert.equal(manager.status().phase, 'stopped')
})

test('an unexpected child exit moves the manager to error and closes the gateway', async () => {
  const { manager, spawns, gateways } = fixture()
  await manager.open('/work')
  const child = spawns[0].child
  child.exitCode = 1
  child.emit('exit', 1, null)
  assert.equal(manager.status().phase, 'error')
  assert.equal(manager.status().error, 'code-server exited (code=1, signal=null)')
  assert.equal(manager.status().url, undefined)
  assert.equal(gateways[0].closed, true)
  await manager.stop()
  assert.equal(manager.status().phase, 'stopped')
})

test('stop waits for an in-flight start, ends stopped and notifies onStopped', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let stopped = 0
  const { manager, spawns } = fixture({
    provisioner: {
      async provision(options) {
        await gate
        options.onProgress?.('preparing code-server')
        return { root: '/fake/code-server', node: '/fake/node', userDataDir: '/fake/user-data', extensionsDir: '/fake/extensions' }
      },
    },
    onStopped: () => { stopped += 1 },
  })
  const opening = manager.open('/work')
  const stopping = manager.stop()
  release()
  await opening
  const result = await stopping
  assert.equal(result.phase, 'stopped')
  assert.equal(manager.status().phase, 'stopped')
  assert.equal(manager.status().url, undefined)
  assert.equal(spawns[0].child.exitCode, 0)
  assert.equal(stopped, 1)
})

test('generation increments on each successful start', async () => {
  const { manager } = fixture()
  await manager.open('/work')
  assert.equal(manager.status().generation, 1)
  await manager.stop()
  await manager.open('/work')
  assert.equal(manager.status().generation, 2)
  await manager.stop()
})

test('open called while a stop is in flight waits for it and starts a new process', async () => {
  let releaseKill
  const killGate = new Promise(resolve => { releaseKill = resolve })
  const { manager, spawns } = fixture({
    kill: async child => {
      if (child === undefined || child.exitCode !== null) return
      await killGate
      child.exitCode = 0
      child.emit('exit', 0, null)
    },
  })
  await manager.open('/work')
  const stopping = manager.stop()
  const reopening = manager.open('/work')
  let reopened = false
  reopening.then(() => { reopened = true }, () => { reopened = true })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(reopened, false)
  assert.equal(spawns.length, 1)
  releaseKill()
  const stopped = await stopping
  const reopenedSnapshot = await reopening
  assert.equal(stopped.phase, 'stopped')
  assert.equal(reopenedSnapshot.phase, 'running')
  assert.equal(reopenedSnapshot.generation, 2)
  assert.equal(spawns.length, 2)
  await manager.stop()
})

test('an open queued behind a stop that waits for a slow start starts only after the stop', async () => {
  let release
  const provisionGate = new Promise(resolve => { release = resolve })
  const { manager, spawns } = fixture({
    provisioner: {
      async provision(options) {
        await provisionGate
        options.onProgress?.('preparing code-server')
        return { root: '/fake/code-server', node: '/fake/node', userDataDir: '/fake/user-data', extensionsDir: '/fake/extensions' }
      },
    },
  })
  const opening = manager.open('/work')
  const stopping = manager.stop()
  const reopening = manager.open('/work')
  release()
  const first = await opening
  const stopped = await stopping
  const second = await reopening
  assert.equal(first.phase, 'running')
  assert.equal(stopped.phase, 'stopped')
  assert.equal(second.phase, 'running')
  assert.equal(second.generation, 2)
  assert.equal(spawns.length, 2)
  await manager.stop()
})

test('concurrent open calls for different workspaces serialize in call order', async () => {
  const { manager, spawns } = fixture()
  const first = manager.open('/work-a')
  const second = manager.open('/work-b')
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.phase, 'running')
  assert.equal(a.workspace, '/work-a')
  assert.equal(b.phase, 'running')
  assert.equal(b.workspace, '/work-b')
  assert.equal(spawns.length, 2)
  assert.equal(manager.status().workspace, '/work-b')
  await manager.stop()
})

test('editorRequest posts an open action to the extension control server', async () => {
  const calls = []
  const { manager } = fixture({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (String(url).endsWith('/healthz')) return { ok: true }
      return { ok: true, json: async () => ({ ok: true }) }
    },
  })
  await manager.open('/work')
  await manager.editorRequest('open', { path: 'C:\\work\\a.ts', line: 5, endLine: 7 })
  const call = calls.find(item => String(item.url).endsWith('/request'))
  assert.ok(call)
  assert.equal(call.url, 'http://127.0.0.1:4002/request')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers['x-dsh-token'], 'control-token')
  assert.deepEqual(JSON.parse(call.init.body), { type: 'open', path: 'C:\\work\\a.ts', line: 5, endLine: 7 })
  await manager.stop()
  await assert.rejects(manager.editorRequest('open', { path: '/work/a.ts', line: 1, endLine: 1 }), /not running/)
})

test('editorRequest surfaces a control server failure', async () => {
  const { manager } = fixture({
    fetchImpl: async (url) => {
      if (String(url).endsWith('/healthz')) return { ok: true }
      return { ok: false, status: 500, json: async () => ({ ok: false, error: 'no such file' }) }
    },
  })
  await manager.open('/work')
  await assert.rejects(manager.editorRequest('open', { path: '/missing.ts', line: 1, endLine: 1 }), /no such file/)
  await manager.stop()
})

test('editorRequest posts a diff action with the before and after text', async () => {
  const calls = []
  const { manager } = fixture({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (String(url).endsWith('/healthz')) return { ok: true }
      return { ok: true, json: async () => ({ ok: true }) }
    },
  })
  await manager.open('/work')
  await manager.editorRequest('diff', { path: 'C:\\work\\a.ts', before: 'old text', after: 'new text' })
  const call = calls.find(item => String(item.url).endsWith('/request'))
  assert.ok(call)
  assert.equal(call.url, 'http://127.0.0.1:4002/request')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers['x-dsh-token'], 'control-token')
  assert.deepEqual(JSON.parse(call.init.body), { type: 'diff', path: 'C:\\work\\a.ts', before: 'old text', after: 'new text' })
  await manager.stop()
})

test('editorRequest returns the result of a state query', async () => {
  const state = {
    active: {
      path: 'C:\\work\\a.ts',
      languageId: 'typescript',
      isDirty: false,
      selection: { startLine: 1, endLine: 3 },
    },
    editors: ['C:\\work\\a.ts'],
  }
  const calls = []
  const { manager } = fixture({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (String(url).endsWith('/healthz')) return { ok: true }
      return { ok: true, json: async () => ({ ok: true, result: state }) }
    },
  })
  await manager.open('/work')
  const result = await manager.editorRequest('state')
  assert.deepEqual(result, state)
  const call = calls.find(item => String(item.url).endsWith('/request'))
  assert.deepEqual(JSON.parse(call.init.body), { type: 'state' })
  await manager.stop()
})
