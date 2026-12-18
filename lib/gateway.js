import http from 'node:http'
import net from 'node:net'

function parseUrl(req) {
  return new URL(req.url ?? '/', 'http://localhost')
}

function hostAllowed(req, port) {
  const host = String(req.headers.host ?? '').toLowerCase()
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
}

function originAllowed(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase()
  } catch {
    return false
  }
}

async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw new Error('Request body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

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
  const dragBridgeScript = `(() => {
  if (window.__dshCodeServerDragBridge) return
  window.__dshCodeServerDragBridge = true
  const MARK = 'dsh-code-server-drag'
  const post = message => {
    try { window.parent.postMessage(Object.assign({ dshCodeServerDrag: MARK }, message), '*') } catch (error) {}
  }
  const read = (transfer, type) => {
    try { return String(transfer.getData(type) || '') } catch (error) { return '' }
  }
  const isCodeDrag = transfer => {
    let types = []
    try { types = Array.from(transfer.types || []) } catch (error) {}
    return types.some(type => {
      const value = String(type).toLowerCase()
      return value === 'codefiles' || value === 'codeeditors' || value === 'resourceurls' || value === 'application/vnd.code.uri-list'
    })
  }
  const trimEditors = text => {
    try {
      const value = JSON.parse(text)
      if (!Array.isArray(value)) return '[]'
      return JSON.stringify(value
        .map(editor => editor && typeof editor === 'object' && typeof editor.resource === 'string' ? { resource: editor.resource } : null)
        .filter(editor => editor !== null))
    } catch (error) { return '[]' }
  }
  let startSent = false
  const onDragStart = event => {
    if (startSent) return
    const transfer = event.dataTransfer
    if (!transfer || !isCodeDrag(transfer)) return
    startSent = true
    let types = []
    try { types = Array.from(transfer.types || []) } catch (error) {}
    post({
      phase: 'start',
      payload: {
        types,
        codeFiles: read(transfer, 'CodeFiles'),
        resourceUrls: read(transfer, 'ResourceURLs'),
        codeEditors: trimEditors(read(transfer, 'CodeEditors')),
        uriList: read(transfer, 'application/vnd.code.uri-list'),
      },
    })
    setTimeout(() => { startSent = false }, 0)
  }
  document.addEventListener('dragstart', onDragStart)
  window.addEventListener('dragstart', onDragStart)
  let lastOver = 0
  window.addEventListener('dragover', event => {
    const now = Date.now()
    if (now - lastOver < 100) return
    lastOver = now
    post({ phase: 'over', clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY })
  }, true)
  window.addEventListener('dragend', event => {
    post({ phase: 'end', clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY })
  }, true)
})()
`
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
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        let payload
        try {
          payload = JSON.parse(await readBody(req))
        } catch (error) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: error.message }))
          return
        }
        const controller = new AbortController()
        const abort = () => controller.abort()
        req.once('aborted', abort)
        res.once('close', () => { if (!res.writableEnded) abort() })
        try {
          const result = await onEvent(payload, { signal: controller.signal })
          if (result === undefined) {
            res.writeHead(204, { 'referrer-policy': 'no-referrer' })
            res.end()
          } else {
            res.writeHead(200, {
              'content-type': 'application/json',
              'cache-control': 'no-store',
              'referrer-policy': 'no-referrer',
            })
            res.end(JSON.stringify(result))
          }
        } catch (error) {
          const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600
            ? error.status
            : 500
          if (!res.headersSent) {
            res.writeHead(status, {
              'content-type': 'application/json',
              'cache-control': 'no-store',
              'referrer-policy': 'no-referrer',
            })
          }
          if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
        }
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
        res.end(req.method === 'HEAD' ? undefined : dragBridgeScript)
        return
      }
      const upstreamPath = `${url.pathname.slice(prefix.length)}${url.search}`
      const headers = { ...req.headers }
      const fetchDest = String(req.headers['sec-fetch-dest'] ?? '')
      const acceptsHtml = String(req.headers.accept ?? '').includes('text/html')
      const htmlRequest = fetchDest === 'document' || fetchDest === 'iframe' || acceptsHtml
      if (htmlRequest) delete headers['accept-encoding']
      const upstreamReq = http.request({
        host: upstreamHost,
        port: upstreamPort,
        method: req.method,
        path: upstreamPath,
        headers,
      }, upstreamRes => {
        const status = upstreamRes.statusCode ?? 502
        const responseHeaders = { ...upstreamRes.headers, 'referrer-policy': 'no-referrer' }
        const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase()
        if (status === 200 && contentType.includes('text/html') && responseHeaders['content-encoding'] === undefined) {
          const chunks = []
          upstreamRes.on('data', chunk => chunks.push(chunk))
          upstreamRes.on('end', () => {
            let html = Buffer.concat(chunks).toString('utf8')
            const tag = `<script src="${dragBridgePath}"></script>`
            const lower = html.toLowerCase()
            const at = lower.lastIndexOf('</body>')
            html = at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at)
            const body = Buffer.from(html, 'utf8')
            delete responseHeaders['content-length']
            delete responseHeaders['transfer-encoding']
            responseHeaders['content-length'] = String(body.length)
            if (!res.headersSent) res.writeHead(status, responseHeaders)
            res.end(body)
          })
          return
        }
        res.writeHead(status, responseHeaders)
        upstreamRes.pipe(res)
      })
      upstreamReq.on('error', error => {
        log(`gateway HTTP upstream error: ${error.message}`)
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        if (!res.writableEnded) res.end('code-server unavailable\n')
      })
      req.on('aborted', () => upstreamReq.destroy())
      req.pipe(upstreamReq)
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
      const upstreamPath = `${url.pathname.slice(prefix.length)}${url.search}`
      const upstream = net.connect({ host: upstreamHost, port: upstreamPort }, () => {
        const lines = [`${req.method ?? 'GET'} ${upstreamPath} HTTP/1.1`]
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (head?.length) upstream.write(head)
        upstream.pipe(socket)
        socket.pipe(upstream)
      })
      upstream.on('error', error => {
        log(`gateway WS upstream error: ${error.message}`)
        socket.destroy()
      })
      socket.on('error', () => upstream.destroy())
      socket.on('close', () => upstream.destroy())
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
