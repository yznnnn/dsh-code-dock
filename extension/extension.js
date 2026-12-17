const http = require('node:http')
const path = require('node:path')
const vscode = require('vscode')

let controlServer
let statusBar

function eventUrl() {
  return process.env.DSH_CODE_SERVER_EVENT_URL || ''
}

function selectionPayload(editor, currentLineOnly = false) {
  const document = editor.document
  const selection = editor.selection
  const empty = selection.isEmpty || currentLineOnly
  let startLine = empty ? selection.active.line : selection.start.line
  let endLine = empty ? selection.active.line : selection.end.line
  if (!empty && endLine > startLine && selection.end.character === 0) endLine -= 1
  if (endLine < startLine) endLine = startLine
  const text = empty ? document.lineAt(startLine).text : document.getText(selection)
  if (text === '') return undefined
  const absolutePath = document.uri.fsPath
  let relativePath = ''
  try {
    relativePath = vscode.workspace.asRelativePath(document.uri, false).replace(/\\/g, '/')
  } catch {
    relativePath = path.basename(absolutePath).replace(/\\/g, '/')
  }
  if (relativePath === absolutePath || relativePath === absolutePath.replace(/\\/g, '/')) {
    relativePath = path.basename(absolutePath)
  }
  return {
    type: 'selection',
    text,
    absolutePath,
    relativePath,
    startLine: startLine + 1,
    endLine: endLine + 1,
    languageId: document.languageId,
    documentVersion: document.version,
  }
}

async function sendSelection(currentLineOnly = false) {
  const editor = vscode.window.activeTextEditor
  if (editor === undefined) {
    vscode.window.showInformationMessage('DSH: no active editor')
    return
  }
  if (editor.document.uri.scheme !== 'file') {
    vscode.window.showInformationMessage('DSH: save the document to a file first')
    return
  }
  const payload = selectionPayload(editor, currentLineOnly)
  if (payload === undefined) {
    vscode.window.showInformationMessage('DSH: nothing to send')
    return
  }
  const url = eventUrl()
  if (url === '') {
    vscode.window.showErrorMessage('DSH: bridge endpoint is not configured')
    return
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    vscode.window.setStatusBarMessage('DSH: selection sent', 2500)
  } catch (error) {
    vscode.window.showErrorMessage(`DSH: failed to send selection (${error.message})`)
  }
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > limit) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

function startControlServer(port, token) {
  controlServer = http.createServer(async (req, res) => {
    try {
      if (req.headers['x-dsh-token'] !== token) {
        json(res, 401, { ok: false, error: 'unauthorized' })
        return
      }
      if (req.method === 'GET' && req.url === '/health') {
        json(res, 200, { ok: true, pid: process.pid })
        return
      }
      if (req.method !== 'POST' || req.url !== '/open') {
        json(res, 404, { ok: false, error: 'not found' })
        return
      }
      const body = await readJson(req)
      if (typeof body.path !== 'string' || body.path === '') {
        json(res, 400, { ok: false, error: 'path is required' })
        return
      }
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(body.path))
      const editor = await vscode.window.showTextDocument(document, { preview: false })
      const line = Math.max(1, Number(body.line) || 1)
      const endLine = Math.max(line, Number(body.endLine) || line)
      const start = new vscode.Position(line - 1, 0)
      const end = document.lineAt(Math.min(endLine - 1, Math.max(0, document.lineCount - 1))).range.end
      editor.selection = new vscode.Selection(start, end)
      editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
      json(res, 200, { ok: true })
    } catch (error) {
      json(res, 500, { ok: false, error: String(error?.message ?? error) })
    }
  })
  controlServer.listen(port, '127.0.0.1', () => {
    console.log(`[dsh-code-bridge] control server listening on 127.0.0.1:${port}`)
  })
  controlServer.on('error', error => {
    vscode.window.showErrorMessage(`DSH: control server failed (${error.message})`)
  })
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('dshCodeServer.sendSelection', () => sendSelection(false)),
    vscode.commands.registerCommand('dshCodeServer.sendCurrentLine', () => sendSelection(true)),
  )

  const port = Number(process.env.DSH_CODE_SERVER_CONTROL_PORT || 0)
  const token = process.env.DSH_CODE_SERVER_CONTROL_TOKEN || ''
  if (Number.isInteger(port) && port > 0 && token !== '') startControlServer(port, token)

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusBar.text = 'DSH'
  statusBar.tooltip = 'DSH: send selection to chat'
  statusBar.command = 'dshCodeServer.sendSelection'
  statusBar.show()
  context.subscriptions.push(statusBar)

  if (vscode.workspace.getConfiguration().get('chat.disableAIFeatures') === true) {
    const closeEmptySecondarySideBar = () => {
      if (vscode.workspace.getConfiguration().get('chat.disableAIFeatures') !== true) return
      Promise.resolve(vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar')).catch(() => {})
    }
    closeEmptySecondarySideBar()
    const timer = setTimeout(closeEmptySecondarySideBar, 1200)
    context.subscriptions.push(new vscode.Disposable(() => clearTimeout(timer)))
  }
}

function deactivate() {
  controlServer?.close()
  controlServer = undefined
}

module.exports = { activate, deactivate }
