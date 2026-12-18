import http from 'node:http'

import { createBridgeHandler } from './bridge.js'
import { DRAG_BRIDGE_SCRIPT } from './drag-bridge.js'
import { createProxy } from './proxy.js'
import { hostAllowed, originAllowed, parseUrl } from './security.js'

/**
 * Plugin-owned loopback HTTP + WebSocket gateway.
 *
 * /g/<token>/... is a path-token-protected reverse proxy to code-server.
 * /bridge/<token> receives editor events from the VSIX over loopback.
 */
export function createGateway({
  token,
  bridgeToken,
  upstreamHost = '127.0.0.1',
  upstreamPort,
  onEvent,
  log = () => {},
}) {
  if (!token || !bridgeToken) throw new Error('gateway tokens are required')
  if (!Number.isInteger(upstreamPort)) throw new Error('gateway upstreamPort is required')
  const prefix = `/g/${token}`
  const bridgePath = `/bridge/${bridgeToken}`
  const dragBridgePath = `${prefix}/__dsh-drag-bridge.js`
  const handleBridge = createBridgeHandler({ onEvent, log })
  const proxy = createProxy({ upstreamHost, upstreamPort, prefix, dragBridgePath, log })

  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address()?.port
      if (!hostAllowed(req, port)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }
      const url = parseUrl(req)
      if (url.pathname === bridgePath) {
        await handleBridge(req, res)
        return
      }
      if (url.pathname === prefix) {
        res.writeHead(302, { location: `${prefix}/${url.search}`, 'referrer-policy': 'no-referrer' })
        res.end()
        return
      }
      if (!url.pathname.startsWith(`${prefix}/`)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Not found')
        return
      }
      if (!originAllowed(req)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }
      if (url.pathname === dragBridgePath) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD' })
          res.end()
          return
        }
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        res.end(req.method === 'HEAD' ? undefined : DRAG_BRIDGE_SCRIPT)
        return
      }
      proxy.handleHttp(req, res, url)
    } catch (error) {
      log(`gateway HTTP error: ${error.stack ?? error}`)
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      if (!res.writableEnded) res.end('gateway error\n')
    }
  })

  server.on('upgrade', (req, socket, head) => {
    try {
      const port = server.address()?.port
      if (!hostAllowed(req, port) || !originAllowed(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      const url = parseUrl(req)
      if (!url.pathname.startsWith(`${prefix}/`)) {
        socket.destroy()
        return
      }
      proxy.handleUpgrade(req, socket, head, url)
    } catch (error) {
      log(`gateway WS error: ${error.stack ?? error}`)
      socket.destroy()
    }
  })

  return server
}

export async function listenGateway(options) {
  const server = createGateway(options)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const port = server.address().port
  let closing
  return {
    server,
    port,
    origin: `http://127.0.0.1:${port}`,
    close: () => {
      if (closing !== undefined) return closing
      closing = new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
      return closing
    },
  }
}
