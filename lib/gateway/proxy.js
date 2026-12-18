import http from 'node:http'
import net from 'node:net'

/** Insert the drag bridge script tag before the last closing body tag. */
export function injectScript(html, tag) {
  const lower = html.toLowerCase()
  const at = lower.lastIndexOf('</body>')
  return at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at)
}

/**
 * HTTP + WebSocket reverse proxy for `/g/<token>/...` to code-server.
 * HTML responses get the drag bridge script injected (identity encoding only).
 */
export function createProxy({ upstreamHost = '127.0.0.1', upstreamPort, prefix, dragBridgePath, log = () => {} }) {
  const tag = `<script src="${dragBridgePath}"></script>`

  function handleHttp(req, res, url) {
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
          const html = injectScript(Buffer.concat(chunks).toString('utf8'), tag)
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
  }

  function handleUpgrade(req, socket, head, url) {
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
  }

  return { handleHttp, handleUpgrade }
}
