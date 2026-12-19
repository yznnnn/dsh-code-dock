const http = require('node:http')
const path = require('node:path')
const vscode = require('vscode')
const { buildCommitMessageRequest, MAX_REQUIREMENTS_CHARS } = require('./git.js')
const { selectionPayload } = require('./selection.js')
const protocol = require('./shared/protocol.cjs')
const { normalizeEditorAction } = require('./editor-actions.js')
const { isWithin, isWithinWorkspaceFolders } = require('./workspace-boundary.js')
const { followStatusView } = require('./follow-status.js')

let controlServer
let statusBar
let followStatusBar
let followAgentEnabled = false
let followAgentKnown = false
const COMMIT_MESSAGE_TIMEOUT_MS = 120_000
const DIFF_SCHEME = 'dsh-code-server-diff'
const MAX_ACTION_BODY_BYTES = 16 * 1024 * 1024
const MAX_DIFF_DOCUMENTS = 64
const diffDocuments = new Map()
let diffSequence = 0
const MAX_TERMINAL_OUTPUT = 64 * 1024
const terminals = new Map()
let terminalSequence = 0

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

async function followRequest(payload) {
  const url = eventUrl()
  if (url === '') throw new Error('DSH bridge endpoint is not configured')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  let data
  try { data = await response.json() } catch { /* non-json */ }
  if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
  const follow = data?.result?.follow
  if (typeof follow !== 'boolean') throw new Error('DSH returned no follow state')
  return follow
}

function queryFollowAgent() {
  return followRequest({ type: protocol.MESSAGE_TYPES.followState })
}

function setFollowAgent(enabled) {
  return followRequest({ type: protocol.MESSAGE_TYPES.setFollow, enabled })
}

function renderFollowStatusBar(error) {
  if (followStatusBar === undefined) return
  const view = followStatusView(followAgentEnabled, error)
  followStatusBar.text = view.text
  followStatusBar.tooltip = view.tooltip
}

async function refreshFollowAgent() {
  try {
    followAgentEnabled = await queryFollowAgent()
    followAgentKnown = true
    renderFollowStatusBar()
  } catch (error) {
    renderFollowStatusBar(String(error?.message ?? error))
  }
}

async function toggleFollowAgent() {
  try {
    if (!followAgentKnown) followAgentEnabled = await queryFollowAgent()
    const enabled = await setFollowAgent(!followAgentEnabled)
    followAgentEnabled = enabled
    followAgentKnown = true
    renderFollowStatusBar()
    vscode.window.setStatusBarMessage(`DSH: 已${enabled ? '开启' : '关闭'}跟随 DSH 修改`, 2500)
  } catch (error) {
    renderFollowStatusBar(String(error?.message ?? error))
    vscode.window.showErrorMessage(`DSH: failed to update follow-agent setting (${error?.message ?? error})`)
  }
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
    const message = data?.result?.message
    if (typeof message !== 'string' || message.trim() === '') {
      throw new Error('DSH returned an empty commit message')
    }
    return message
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

function visibleRangeOf(editor) {
  const range = editor.visibleRanges[0]
  if (range === undefined) {
    return { startLine: editor.selection.start.line + 1, endLine: editor.selection.end.line + 1 }
  }
  return { startLine: range.start.line + 1, endLine: range.end.line + 1 }
}

function readActiveTab() {
  const tab = vscode.window.tabGroups?.activeTabGroup?.activeTab
  if (tab === undefined) return null
  const input = tab.input
  if (input instanceof vscode.TabInputText) return { kind: 'text', path: input.uri.fsPath }
  if (input instanceof vscode.TabInputTextDiff) {
    return { kind: 'diff', original: input.original.toString(), modified: input.modified.toString() }
  }
  return { kind: 'other', label: tab.label }
}

function readEditorState() {
  const editor = vscode.window.activeTextEditor
  const active = editor === undefined
    ? null
    : {
        path: editor.document.uri.fsPath,
        languageId: editor.document.languageId,
        isDirty: editor.document.isDirty,
        selection: {
          startLine: editor.selection.start.line + 1,
          endLine: editor.selection.end.line + 1,
          startColumn: editor.selection.start.character + 1,
          endColumn: editor.selection.end.character + 1,
        },
        visibleRange: visibleRangeOf(editor),
      }
  const editors = []
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputText) editors.push(tab.input.uri.fsPath)
    }
  }
  return { active, activeTab: readActiveTab(), editors }
}

function toLocationInfos(found) {
  if (!Array.isArray(found)) return []
  const locations = []
  for (const item of found) {
    if (item === null || typeof item !== 'object') continue
    const uri = item.targetUri ?? item.uri
    const range = item.targetSelectionRange ?? item.range ?? item.targetRange
    if (uri === undefined || range === undefined) continue
    locations.push({
      path: uri.fsPath,
      line: range.start.line + 1,
      column: range.start.character + 1,
      endLine: range.end.line + 1,
      endColumn: range.end.character + 1,
    })
  }
  return locations
}

function symbolKindName(kind) {
  const name = typeof kind === 'number' ? vscode.SymbolKind[kind] : undefined
  return typeof name === 'string' ? name.toLowerCase() : String(kind)
}

function toSymbolInfos(found) {
  if (!Array.isArray(found)) return []
  const symbols = []
  const visit = (item, depth) => {
    if (item === null || typeof item !== 'object') return
    const range = item.range ?? item.location?.range
    if (range === undefined) return
    const info = {
      name: typeof item.name === 'string' ? item.name : '',
      kind: symbolKindName(item.kind),
      startLine: range.start.line + 1,
      endLine: range.end.line + 1,
      depth,
    }
    if (typeof item.detail === 'string' && item.detail !== '') info.detail = item.detail
    symbols.push(info)
    if (Array.isArray(item.children)) for (const child of item.children) visit(child, depth + 1)
  }
  for (const item of found) visit(item, 0)
  return symbols
}

function stripAnsi(text) {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function appendTerminalOutput(entry, chunk) {
  entry.output += stripAnsi(chunk)
  if (entry.output.length > MAX_TERMINAL_OUTPUT) entry.output = entry.output.slice(-MAX_TERMINAL_OUTPUT)
}

function waitForShellIntegration(terminal, timeoutMs) {
  if (terminal.shellIntegration !== undefined) return Promise.resolve(terminal.shellIntegration)
  return new Promise(resolve => {
    let subscription
    const timer = setTimeout(() => { subscription?.dispose(); resolve(undefined) }, timeoutMs)
    subscription = vscode.window.onDidChangeTerminalShellIntegration(event => {
      if (event.terminal !== terminal) return
      clearTimeout(timer)
      subscription.dispose()
      resolve(event.shellIntegration)
    })
  })
}

async function startTerminal(action) {
  const name = action.name ?? `DSH: ${action.command.length > 40 ? `${action.command.slice(0, 40)}…` : action.command}`
  const terminal = vscode.window.createTerminal({ name })
  const id = `t${++terminalSequence}`
  const entry = { id, name, command: action.command, terminal, running: true, exitCode: undefined, output: '', execution: undefined }
  terminals.set(id, entry)
  terminal.show(true)
  const integration = await waitForShellIntegration(terminal, 8000)
  if (integration === undefined) {
    terminal.sendText(action.command)
  } else {
    const execution = integration.executeCommand(action.command)
    entry.execution = execution
    void (async () => {
      try {
        for await (const chunk of execution.read()) appendTerminalOutput(entry, chunk)
      } catch { /* output stream ended */ }
    })()
  }
  return { id, name, command: action.command, running: true }
}

function listTerminals() {
  return {
    terminals: [...terminals.values()].map(entry => ({
      id: entry.id,
      name: entry.name,
      command: entry.command,
      running: entry.running,
      ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
    })),
  }
}

function readTerminal(action) {
  const entry = terminals.get(action.id)
  if (entry === undefined) throw new Error(`unknown terminal: ${action.id}`)
  return {
    id: entry.id,
    name: entry.name,
    command: entry.command,
    running: entry.running,
    ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
    output: entry.output,
  }
}

function stopTerminal(action) {
  const entry = terminals.get(action.id)
  if (entry === undefined) throw new Error(`unknown terminal: ${action.id}`)
  entry.running = false
  entry.terminal.dispose()
  return { id: entry.id, stopped: true }
}

function actionDocumentUri(action) {
  if (action.path !== undefined) return vscode.Uri.file(action.path)
  const editor = vscode.window.activeTextEditor
  if (editor === undefined) throw new Error('no active editor: pass path')
  return editor.document.uri
}

function requireWorkspaceUri(uri) {
  const folders = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath)
  if (uri?.scheme !== 'file' || !isWithinWorkspaceFolders(folders, uri.fsPath)) {
    throw new Error('path is outside the Code Server workspace')
  }
  return uri
}

async function formatDocumentAction(action) {
  const uri = requireWorkspaceUri(actionDocumentUri(action))
  const document = await vscode.workspace.openTextDocument(uri)
  const config = vscode.workspace.getConfiguration('editor', uri)
  const options = { tabSize: Number(config.get('tabSize') ?? 2), insertSpaces: config.get('insertSpaces') !== false }
  const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', uri, options)
  if (!Array.isArray(edits) || edits.length === 0) return { path: uri.fsPath, changed: false, edits: 0 }
  const workspaceEdit = new vscode.WorkspaceEdit()
  for (const textEdit of edits) workspaceEdit.replace(uri, textEdit.range, textEdit.newText)
  const applied = await vscode.workspace.applyEdit(workspaceEdit)
  if (applied) await document.save()
  return { path: uri.fsPath, changed: applied === true, edits: edits.length }
}

async function renameSymbolAction(action) {
  let uri
  let position
  if (action.path !== undefined) {
    uri = requireWorkspaceUri(vscode.Uri.file(action.path))
    position = new vscode.Position((action.line ?? 1) - 1, (action.column ?? 1) - 1)
  } else {
    const editor = vscode.window.activeTextEditor
    if (editor === undefined) throw new Error('no active editor: pass path, line and column')
    uri = requireWorkspaceUri(editor.document.uri)
    position = editor.selection.active
  }
  const edit = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', uri, position, action.newName)
  if (edit === undefined || edit === null) return { changed: false, files: [] }
  const files = []
  if (typeof edit.entries !== 'function') throw new Error('rename provider returned an unsupported edit')
  for (const [entryUri] of edit.entries()) {
    requireWorkspaceUri(entryUri)
    files.push(entryUri.fsPath)
  }
  const applied = await vscode.workspace.applyEdit(edit)
  if (applied) {
    for (const file of files) {
      try {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file))
        await document.save()
      } catch { /* ignore */ }
    }
  }
  return { changed: applied === true, files }
}

async function organizeImportsAction(action) {
  const uri = requireWorkspaceUri(actionDocumentUri(action))
  const document = await vscode.workspace.openTextDocument(uri)
  await vscode.window.showTextDocument(document, { preview: false })
  const before = document.getText()
  await vscode.commands.executeCommand('editor.action.organizeImports')
  await new Promise(resolve => setTimeout(resolve, 300))
  const changed = document.getText() !== before
  if (changed) await document.save()
  return { path: uri.fsPath, changed }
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
      if (req.method !== 'POST' || req.url !== '/request') {
        json(res, 404, { ok: false, error: 'not found' })
        return
      }
      const body = await readJson(req, MAX_ACTION_BODY_BYTES)
      let action
      try { action = normalizeEditorAction(body) } catch (error) {
        json(res, 400, { ok: false, error: String(error?.message ?? error) })
        return
      }
      let result
      if (action.type === 'open') {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(action.path))
        const editor = await vscode.window.showTextDocument(document, { preview: false })
        const start = new vscode.Position(action.line - 1, 0)
        const end = document.lineAt(Math.min(action.endLine - 1, Math.max(0, document.lineCount - 1))).range.end
        editor.selection = new vscode.Selection(start, end)
        editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
      } else if (action.type === 'diff') {
        const name = path.basename(action.path)
        const id = ++diffSequence
        const left = vscode.Uri.parse(`${DIFF_SCHEME}:/${id}/before/${encodeURIComponent(name)}`)
        const right = vscode.Uri.parse(`${DIFF_SCHEME}:/${id}/after/${encodeURIComponent(name)}`)
        diffDocuments.set(left.toString(), action.before)
        diffDocuments.set(right.toString(), action.after)
        while (diffDocuments.size > MAX_DIFF_DOCUMENTS) {
          const oldest = diffDocuments.keys().next().value
          diffDocuments.delete(oldest)
        }
        await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (DSH 修改)`, { preview: true })
      } else if (action.type === 'state') {
        result = readEditorState()
      } else if (action.type === 'definition' || action.type === 'references') {
        let uri
        let position
        if (action.path !== undefined) {
          uri = vscode.Uri.file(action.path)
          position = new vscode.Position((action.line ?? 1) - 1, (action.column ?? 1) - 1)
        } else {
          const editor = vscode.window.activeTextEditor
          if (editor === undefined) throw new Error('no active editor: pass path, line and column')
          uri = editor.document.uri
          position = editor.selection.active
        }
        const command = action.type === 'definition' ? 'vscode.executeDefinitionProvider' : 'vscode.executeReferenceProvider'
        const found = await vscode.commands.executeCommand(command, uri, position)
        result = { locations: toLocationInfos(found) }
      } else if (action.type === 'documentSymbol') {
        const uri = action.path !== undefined ? vscode.Uri.file(action.path) : vscode.window.activeTextEditor?.document.uri
        if (uri === undefined) throw new Error('no active editor: pass a path')
        const found = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri)
        result = { symbols: toSymbolInfos(found) }
      } else if (action.type === 'terminalRun') {
        result = await startTerminal(action)
      } else if (action.type === 'terminalList') {
        result = listTerminals()
      } else if (action.type === 'terminalRead') {
        result = readTerminal(action)
      } else if (action.type === 'terminalStop') {
        result = stopTerminal(action)
      } else if (action.type === 'format') {
        result = await formatDocumentAction(action)
      } else if (action.type === 'rename') {
        result = await renameSymbolAction(action)
      } else if (action.type === 'organizeImports') {
        result = await organizeImportsAction(action)
      }
      json(res, 200, result === undefined ? { ok: true } : { ok: true, result })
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
    vscode.commands.registerCommand('dshCodeServer.toggleFollowAgent', toggleFollowAgent),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
      provideTextDocumentContent(uri) {
        return diffDocuments.get(uri.toString()) ?? ''
      },
    }),
    vscode.window.onDidEndTerminalShellExecution(event => {
      for (const entry of terminals.values()) {
        if (entry.terminal === event.terminal && entry.running) {
          entry.running = false
          entry.exitCode = event.exitCode
        }
      }
    }),
    vscode.window.onDidCloseTerminal(terminal => {
      for (const entry of terminals.values()) {
        if (entry.terminal === terminal) entry.running = false
      }
    }),
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused) refreshFollowAgent()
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

  followStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101)
  followStatusBar.text = '$(sync~spin) 跟随 DSH 修改'
  followStatusBar.tooltip = '正在读取 DSH 跟随状态'
  followStatusBar.command = 'dshCodeServer.toggleFollowAgent'
  followStatusBar.show()
  context.subscriptions.push(followStatusBar)
  refreshFollowAgent()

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
  followStatusBar = undefined
  diffDocuments.clear()
}

module.exports = { activate, deactivate }
