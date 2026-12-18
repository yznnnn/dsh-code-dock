import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import test from 'node:test'

import { listenGateway } from '../lib/gateway/index.js'

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

test('proxies HTTP and WebSocket under a path token and receives bridge events', { timeout: 20_000 }, async () => {
  const sockets = new Set()
  const upstream = http.createServer((req, res) => {
    if (req.url === '/hello?x=1') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`upstream:${req.url}`)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  upstream.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    assert.equal(req.url, '/ws?x=1')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.write('UPSTREAM_WS')
  })
  const upstreamPort = await listen(upstream)
  const received = []
  const gateway = await listenGateway({
    token: 'gateway-token',
    bridgeToken: 'bridge-token',
    upstreamPort,
    onEvent: async payload => { received.push(payload) },
  })
  try {
    const response = await fetch(`${gateway.origin}/g/gateway-token/hello?x=1`)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'upstream:/hello?x=1')

    const missing = await fetch(`${gateway.origin}/g/wrong/hello?x=1`)
    assert.equal(missing.status, 404)

    const bridge = await fetch(`${gateway.origin}/bridge/bridge-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'selection', text: 'hello' }),
    })
    assert.equal(bridge.status, 200)
    assert.deepEqual(await bridge.json(), { ok: true, result: { received: true } })
    assert.deepEqual(received, [{ type: 'selection', text: 'hello' }])

    const socket = net.connect(gateway.port, '127.0.0.1')
    await new Promise(resolve => socket.once('connect', resolve))
    const ws = new Promise((resolve, reject) => {
      let data = ''
      const timer = setTimeout(() => reject(new Error(`WS timeout: ${data}`)), 5000)
      socket.on('data', chunk => {
        data += chunk.toString()
        if (data.includes('UPSTREAM_WS')) {
          clearTimeout(timer)
          resolve(data)
        }
      })
      socket.once('error', reject)
    })
    socket.write(`GET /g/gateway-token/ws?x=1 HTTP/1.1\r\nHost: 127.0.0.1:${gateway.port}\r\nOrigin: http://127.0.0.1:${gateway.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)
    const wsData = await ws
    assert.match(wsData, /^HTTP\/1\.1 101/)
    socket.destroy()
  } finally {
    for (const socket of sockets) socket.destroy()
    upstream.closeAllConnections?.()
    await gateway.close()
    await new Promise(resolve => upstream.close(() => resolve()))
  }
})

test('returns bridge handler JSON and maps handler errors', { timeout: 20_000 }, async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404)
    res.end()
  })
  const upstreamPort = await listen(upstream)
  const gateway = await listenGateway({
    token: 'gateway-token',
    bridgeToken: 'bridge-token',
    upstreamPort,
    onEvent: async payload => {
      if (payload.type === 'generateCommitMessage') return { message: 'feat: test' }
      const error = new Error('no active session')
      error.status = 409
      throw error
    },
  })
  try {
    const ok = await fetch(`${gateway.origin}/bridge/bridge-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'generateCommitMessage' }),
    })
    assert.equal(ok.status, 200)
    assert.deepEqual(await ok.json(), { ok: true, result: { message: 'feat: test' } })

    const conflict = await fetch(`${gateway.origin}/bridge/bridge-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'selection' }),
    })
    assert.equal(conflict.status, 409)
    assert.deepEqual(await conflict.json(), { ok: false, error: 'no active session' })
  } finally {
    upstream.closeAllConnections?.()
    await gateway.close()
    await new Promise(resolve => upstream.close(() => resolve()))
  }
})

test('injects the drag bridge into HTML responses and serves its script', { timeout: 20_000 }, async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><html><body>workbench</body></html>')
    } else if (req.url === '/plain') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('<html></html>')
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  const upstreamPort = await listen(upstream)
  const gateway = await listenGateway({
    token: 'gateway-token',
    bridgeToken: 'bridge-token',
    upstreamPort,
    onEvent: async () => {},
  })
  try {
    const page = await fetch(`${gateway.origin}/g/gateway-token/`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.ok(html.includes('<script src="/g/gateway-token/__dsh-drag-bridge.js"></script>'))
    assert.ok(html.includes('</body>'))

    const plain = await fetch(`${gateway.origin}/g/gateway-token/plain`)
    assert.equal(await plain.text(), '<html></html>')

    const script = await fetch(`${gateway.origin}/g/gateway-token/__dsh-drag-bridge.js`)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type'), /javascript/)
    const source = await script.text()
    assert.ok(source.includes('dsh-code-server-drag'))
    assert.ok(source.includes("addEventListener('dragstart'"))
    assert.ok(source.includes("addEventListener('dragend'"))
  } finally {
    upstream.closeAllConnections?.()
    await gateway.close()
    await new Promise(resolve => upstream.close(() => resolve()))
  }
})
