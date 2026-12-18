const http = require('node:http')
const path = require('node:path')
const vscode = require('vscode')
const { buildCommitMessageRequest, MAX_REQUIREMENTS_CHARS } = require('./git.js')
const { selectionPayload } = require('./selection.js')
const protocol = require('./shared/protocol.cjs')

let controlServer
let statusBar
const COMMIT_MESSAGE_TIMEOUT_MS = 120_000
const DIFF_SCHEME = 'dsh-code-server-diff'
const MAX_DIFF_BODY_BYTES = 16 * 1024 * 1024
const MAX_DIFF_DOCUMENTS = 64
const diffDocuments = new Map()
let diffSequence = 0

function eventUrl() {
  return process.env[protocol.ENV_NAMES.eventUrl] || ''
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

function isWithin(root, file) {
  const relative = path.relative(root.toLowerCase(), file.toLowerCase())
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function gitApi() {
  const extension = vscode.extensions.getExtension('vscode.git')
  if (extension === undefined) throw new Error('the built-in Git extension is not available')
  const exports = extension.isActive ? extension.exports : await extension.activate()
  if (exports === undefined || typeof exports.getAPI !== 'function') {
    throw new Error('the built-in Git extension did not provide its API')
  }
  const api = exports.getAPI(1)
  if (api === undefined) throw new Error('the built-in Git extension did not provide API version 1')
  return api
}

async function pickRepository(api) {
  const repositories = Array.isArray(api.repositories) ? api.repositories : []
  if (repositories.length === 0) throw new Error('no Git repository is open')
  const active = vscode.window.activeTextEditor?.document.uri
  if (active?.scheme === 'file') {
    const match = repositories.find(repo => isWithin(repo.rootUri.fsPath, active.fsPath))
    if (match !== undefined) return match
  }
  if (repositories.length === 1) return repositories[0]
  const picked = await vscode.window.showQuickPick(
    repositories.map(repo => ({
      label: path.basename(repo.rootUri.fsPath),
      description: repo.rootUri.fsPath,
      repo,
    })),
    { placeHolder: 'Select a repository for the commit message' },
  )
  return picked?.repo
}

async function requestCommitMessage(request, token) {
  const url = eventUrl()
  if (url === '') throw new Error('bridge endpoint is not configured')
  const controller = new AbortController()
  const cancel = token.onCancellationRequested(() => controller.abort())
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, COMMIT_MESSAGE_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: controller.signal,
    })
    let data
    try {
      data = await response.json()
    } catch { /* non-json */ }
    if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
    if (typeof data?.message !== 'string' || data.message.trim() === '') {
      throw new Error('DSH returned an empty commit message')
    }
    return data.message
  } catch (error) {
    if (timedOut) throw new Error('timed out while waiting for DSH')
    throw error
  } finally {
    clearTimeout(timer)
    cancel.dispose()
  }
}

async function generateCommitMessage() {
  const requirements = await vscode.window.showInputBox({
    title: 'DSH: Generate commit message',
    prompt: '描述你对 commit 文本的要求（可留空）',
    placeHolder: '例如：使用中文、Conventional Commits、不超过 50 字、突出性能优化',
    ignoreFocusOut: true,
    validateInput: value => value.length > MAX_REQUIREMENTS_CHARS ? `最多 ${MAX_REQUIREMENTS_CHARS} 个字符` : undefined,
  })
  if (requirements === undefined) return
  let repo
  try {
    repo = await pickRepository(await gitApi())
  } catch (error) {
    vscode.window.showErrorMessage(`DSH: ${error.message}`)
    return
  }
  if (repo === undefined) return
  if (repo.inputBox.value.trim() !== '') {
    const replace = await vscode.window.showWarningMessage(
      'DSH: replace the current commit message?',
      { modal: true },
      'Replace',
    )
    if (replace !== 'Replace') return
  }
  try {
    await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'DSH: generating commit message',
      cancellable: true,
    }, async (progress, token) => {
      progress.report({ message: 'Reading Git changes…' })
      const request = await buildCommitMessageRequest(repo, requirements, vscode.env.language)
      if (request === undefined) {
        vscode.window.showInformationMessage('DSH: no Git changes to describe')
        return
      }
      progress.report({ message: 'Asking the current DSH session model…' })
      const message = await requestCommitMessage(request, token)
      repo.inputBox.value = message
      vscode.window.setStatusBarMessage('DSH: commit message inserted', 3000)
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      vscode.window.setStatusBarMessage('DSH: commit message generation cancelled', 3000)
      return
    }
    vscode.window.showErrorMessage(`DSH: failed to generate commit message: ${error.message}`)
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
      if (req.method === 'POST' && req.url === '/diff') {
        const body = await readJson(req, MAX_DIFF_BODY_BYTES)
        if (typeof body.path !== 'string' || body.path === '' || typeof body.before !== 'string' || typeof body.after !== 'string') {
          json(res, 400, { ok: false, error: 'path, before and after are required' })
          return
        }
        const name = path.basename(body.path)
        const id = ++diffSequence
        const left = vscode.Uri.parse(`${DIFF_SCHEME}:/${id}/before/${encodeURIComponent(name)}`)
        const right = vscode.Uri.parse(`${DIFF_SCHEME}:/${id}/after/${encodeURIComponent(name)}`)
        diffDocuments.set(left.toString(), body.before)
        diffDocuments.set(right.toString(), body.after)
        while (diffDocuments.size > MAX_DIFF_DOCUMENTS) {
          const oldest = diffDocuments.keys().next().value
          diffDocuments.delete(oldest)
        }
        await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (DSH 修改)`, { preview: true })
        json(res, 200, { ok: true })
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
    vscode.commands.registerCommand('dshCodeServer.generateCommitMessage', generateCommitMessage),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
      provideTextDocumentContent(uri) {
        return diffDocuments.get(uri.toString()) ?? ''
      },
    }),
  )

  const port = Number(process.env[protocol.ENV_NAMES.controlPort] || 0)
  const token = process.env[protocol.ENV_NAMES.controlToken] || ''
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
  diffDocuments.clear()
}

module.exports = { activate, deactivate }
