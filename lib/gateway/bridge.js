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
 * `POST /bridge/<token>` — receives editor events from the VSIX over loopback.
 * Returns 204 when the handler has no reply, otherwise the handler's JSON.
 */
export function createBridgeHandler({ onEvent, log = () => {} }) {
  return async function handleBridge(req, res) {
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
      log(`bridge handler error: ${error?.stack ?? error}`)
      if (!res.headersSent) {
        res.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
      }
      if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
    }
  }
}
