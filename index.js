import { randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

import protocol from './extension/shared/protocol.cjs'
import { generateCommitMessage, normalizeCommitMessageRequest } from './lib/commit-message.js'
import { Config, normalizeConfig } from './lib/config.js'
import { createCodeServerManager } from './lib/code-server-manager.js'
import {
  createCodeServerContextTool,
  createCodeServerDefinitionTool,
  createCodeServerFormatTool,
  createCodeServerOpenTool,
  createCodeServerOrganizeImportsTool,
  createCodeServerReferencesTool,
  createCodeServerRenameTool,
  createCodeServerSymbolsTool,
  createCodeServerTerminalTool,
} from './lib/code-server-tool.js'
import { createEditorAccess } from './lib/editor-access.js'
import { statusError } from './lib/errors.js'
import { eventAcceptor } from './lib/event-routing.js'
import { SelectionEvents } from './lib/events.js'
import { changedLineRange, fileEditsFromToolResult } from './lib/follow-agent.js'
import { expandHome } from './lib/platform.js'
import { createRuntimeProvisioner } from './lib/runtime-provisioner.js'
import { createSessionModel } from './lib/session-model.js'
import {
  CODE_SERVER_FILE_EDIT_TOOLS,
  CODE_SERVER_TERMINAL_TOOL,
  enabledToolNames,
  registerToolPolicy,
} from './lib/tool-policy.js'

const API = protocol.API_PREFIX
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXTENSION_DIR = path.join(PACKAGE_DIR, 'extension')

export const inject = ['connection', 'tools']
export { Config }

function token() {
  return randomBytes(24).toString('base64url')
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

export const normalizeSelection = protocol.normalizeSelection

export function apply(ctx, config = {}) {
  config = normalizeConfig(config)
  const connection = ctx.connection ?? ctx.get('connection')
  if (connection === undefined) throw new Error('dsh-code-server requires the connection service')

  const version = config.version
  const installDir = path.resolve(expandHome(config.installDir || path.join(os.homedir(), '.dsh', 'code-server')))
  const events = new SelectionEvents()
  const sessionModel = createSessionModel({
    getAgents: () => ctx.get('agents'),
    getLlm: () => ctx.get('llm'),
  })
  // Lease: the last visible Code Server tab that successfully opened the
  // shared process. It owns event delivery and the commit-message model.
  let owner
  const getAgents = () => ctx.get('agents')
  const access = createEditorAccess({ getOwner: () => owner, getAgents })
  // Follow the agent: after a successful edit/write/apply_patch in the owner
  // session, reveal the changed lines and its before/after diff in code-server.
  let followAgent = config.followByDefault
  // Runtime capabilities exposed by the Code Server tab header. The persisted
  // defaults come from Config; toggling here changes the current Host runtime
  // without editing a profile file or restarting the plugin.
  let capabilities = {
    allowFileEdits: config.allowFileEdits,
    allowTerminal: config.allowTerminal,
  }
  let registeredToolNames = []
  const MAX_FOLLOW_DIFF_CHARS = config.maxFollowDiffChars
  let followQueue = Promise.resolve()

  const provisioner = createRuntimeProvisioner({ version, installDir, extensionDir: EXTENSION_DIR })
  const manager = createCodeServerManager({
    version,
    provisioner,
    requestTimeoutMs: config.requestTimeoutMs,
    healthTimeoutMs: config.healthTimeoutMs,
    gatewayToken: token(),
    bridgeToken: token(),
    onEvent: async (payload, options = {}) => {
      if (payload?.type === protocol.MESSAGE_TYPES.generateCommitMessage) {
        return handleGenerateCommitMessage(payload, options.signal)
      }
      if (payload?.type === protocol.MESSAGE_TYPES.followState) {
        protocol.normalizeFollowStateRequest(payload)
        return { follow: followAgent }
      }
      if (payload?.type === protocol.MESSAGE_TYPES.setFollow) {
        const request = protocol.normalizeSetFollowRequest(payload)
        followAgent = request.enabled
        log(`follow agent ${followAgent ? 'enabled' : 'disabled'}`)
        return { follow: followAgent }
      }
      if (owner?.sessionId === undefined) throw statusError(409, 'No DSH session is associated with the open code-server window')
      const status = manager.status()
      if (status.phase !== 'running') throw statusError(409, 'Code Server is not running')
      events.publish({
        ...protocol.normalizeSelection(payload),
        workspace: status.workspace,
        clientId: owner.clientId,
        sessionId: owner.sessionId,
        generation: status.generation,
      })
    },
    onStopped: () => {
      owner = undefined
      events.clear()
    },
  })
  const log = manager.log
  const toolFactories = {
    code_server_open: createCodeServerOpenTool,
    code_server_context: createCodeServerContextTool,
    code_server_definition: createCodeServerDefinitionTool,
    code_server_references: createCodeServerReferencesTool,
    code_server_symbols: createCodeServerSymbolsTool,
    code_server_terminal: createCodeServerTerminalTool,
    code_server_format: createCodeServerFormatTool,
    code_server_rename: createCodeServerRenameTool,
    code_server_organize_imports: createCodeServerOrganizeImportsTool,
  }
  let toolsRegistry
  const toolDisposers = new Map()

  function refreshRegisteredToolNames() {
    registeredToolNames = [...toolDisposers.keys()]
  }

  function registerToolByName(name) {
    if (toolsRegistry === undefined || toolDisposers.has(name)) return
    const create = toolFactories[name]
    if (create === undefined) return
    const tool = create({ manager, authorize: access.authorize, requestTimeoutMs: config.requestTimeoutMs })
    const dispose = toolsRegistry.register(tool)
    toolDisposers.set(name, dispose)
    refreshRegisteredToolNames()
  }

  function unregisterToolByName(name) {
    const dispose = toolDisposers.get(name)
    if (dispose === undefined) return
    toolDisposers.delete(name)
    try { dispose() } catch (error) { log(`failed to unregister ${name}: ${String(error?.message ?? error)}`) }
    refreshRegisteredToolNames()
  }

  function syncToolRegistrations() {
    const wanted = new Set(enabledToolNames(capabilities))
    for (const name of [...toolDisposers.keys()]) {
      if (!wanted.has(name)) unregisterToolByName(name)
    }
    for (const name of wanted) {
      if (!toolDisposers.has(name)) registerToolByName(name)
    }
    refreshRegisteredToolNames()
  }

  async function handleOpen(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    const workspace = body?.cwd
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || !existsSync(workspace) || !statSync(workspace).isDirectory()) {
      return json({ ok: false, error: 'cwd must be an existing absolute directory' }, 400)
    }
    const requestedSessionId = typeof body?.sessionId === 'string' && body.sessionId.length > 0 && body.sessionId.length <= 200
      ? body.sessionId
      : undefined
    const clientId = typeof body?.clientId === 'string' && body.clientId.length > 0 && body.clientId.length <= 200
      ? body.clientId
      : undefined
    if (requestedSessionId === undefined) return json({ ok: false, error: 'sessionId is required' }, 400)
    if (clientId === undefined) return json({ ok: false, error: 'clientId is required' }, 400)
    try {
      const previous = owner
      const result = await manager.open(workspace, { switchWorkspace: body?.switchWorkspace === true })
      if (previous !== undefined && (
        previous.sessionId !== requestedSessionId
        || previous.clientId !== clientId
        || previous.workspace !== workspace
      )) events.clear()
      owner = { sessionId: requestedSessionId, clientId, workspace, at: Date.now(), generation: result.generation }
      return json(result)
    } catch (error) {
      const failed = manager.status()
      const status = Number.isInteger(error?.status) ? error.status : 500
      return json({
        ...failed,
        ok: false,
        error: failed.error ?? String(error?.message ?? error),
        ...(error?.code === undefined ? {} : { code: error.code }),
      }, status)
    }
  }

  async function handleGenerateCommitMessage(payload, signal) {
    const request = normalizeCommitMessageRequest(payload)
    if (owner?.sessionId === undefined) {
      throw statusError(409, 'No DSH session is associated with the open code-server window')
    }
    const selection = sessionModel.resolve(owner.sessionId)
    const message = await generateCommitMessage({ sessionModel, selection, request, sessionId: owner.sessionId, signal })
    log(`generated commit message with ${selection.provider}/${selection.model}`)
    return { message }
  }

  async function handleOpenAt(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    const openRequest = protocol.normalizeOpenAtRequest(body)
    if (owner?.sessionId === undefined) {
      throw statusError(409, 'No DSH session is associated with the open code-server window')
    }
    const sessionId = typeof body?.sessionId === 'string' && body.sessionId !== '' ? body.sessionId : undefined
    if (sessionId !== undefined && sessionId !== owner.sessionId) {
      throw statusError(409, 'Code Server belongs to another DSH session')
    }
    const status = manager.status()
    if (status.phase !== 'running') throw statusError(409, 'Code Server is not running')
    const absolutePath = path.isAbsolute(openRequest.path)
      ? openRequest.path
      : path.resolve(status.workspace ?? '', openRequest.path)
    await manager.editorRequest('open', { path: absolutePath, line: openRequest.line, endLine: openRequest.endLine })
    return json({ ok: true })
  }

  async function handleFollow(request) {
    if (request.method === 'GET') return json({ ok: true, follow: followAgent })
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    if (typeof body?.enabled !== 'boolean') return json({ ok: false, error: 'enabled must be a boolean' }, 400)
    followAgent = body.enabled
    log(`follow agent ${followAgent ? 'enabled' : 'disabled'}`)
    return json({ ok: true, follow: followAgent })
  }

  async function followEdit(edit, range) {
    try {
      await manager.editorRequest('open', { path: edit.path, line: range.startLine, endLine: range.endLine })
      if (edit.before !== null && edit.before !== edit.after && edit.before.length + edit.after.length <= MAX_FOLLOW_DIFF_CHARS) {
        await manager.editorRequest('diff', { path: edit.path, before: edit.before, after: edit.after })
      }
    } catch (error) {
      log(`follow agent failed for ${edit.path}: ${String(error?.message ?? error)}`)
    }
  }

  function handleToolResult(exec, result) {
    try {
      if (!followAgent || result?.isError === true) return
      const sessionId = exec?.agent?.session?.id
      if (owner?.sessionId === undefined || sessionId !== owner.sessionId) return
      if (manager.status().phase !== 'running') return
      const edits = fileEditsFromToolResult(result)
      if (edits.length === 0) return
      for (const edit of edits) {
        const range = changedLineRange(edit.before, edit.after)
        if (range === undefined) continue
        // Keep reveal/diff pairs ordered when one result touches several files.
        followQueue = followQueue.then(() => followEdit(edit, range), () => followEdit(edit, range)).catch(() => {})
      }
    } catch (error) {
      log(`follow agent failed: ${String(error?.message ?? error)}`)
    }
  }

  async function handleEvents(request) {
    const url = new URL(request.url, 'http://localhost')
    const after = Number(url.searchParams.get('after') ?? 0)
    const wait = Number(url.searchParams.get('wait') ?? 20_000)
    const clientId = url.searchParams.get('clientId') || undefined
    const sessionId = url.searchParams.get('sessionId') || undefined
    const workspace = url.searchParams.get('workspace') || undefined
    const generationRaw = url.searchParams.get('generation')
    const generation = generationRaw === null ? undefined : Number(generationRaw)
    if (clientId === undefined || sessionId === undefined || workspace === undefined) {
      return json({ ok: false, error: 'clientId, sessionId and workspace are required' }, 400)
    }
    if (generation !== undefined && !Number.isInteger(generation)) {
      return json({ ok: false, error: 'generation must be an integer' }, 400)
    }
    const subscriberId = `${clientId}:${sessionId}`
    const pending = await events.poll({
      subscriberId,
      after: Number.isFinite(after) ? after : 0,
      waitMs: wait,
      signal: request.signal,
      accept: eventAcceptor({ clientId, workspace, sessionId, generation }),
    })
    return json({ ok: true, events: pending, acked: events.cursorFor(subscriberId) })
  }

  async function handleAck(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    if (typeof body?.clientId !== 'string' || body.clientId === '' || typeof body?.sessionId !== 'string' || body.sessionId === '') {
      return json({ ok: false, error: 'clientId and sessionId are required' }, 400)
    }
    const subscriberId = `${body.clientId}:${body.sessionId}`
    events.ack(subscriberId, Number(body?.seq))
    return json({ ok: true })
  }

  async function handleCapabilities(request) {
    if (request.method === 'GET') return json({ ok: true, capabilities, tools: registeredToolNames })
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'Body must be an object' }, 400)
    }
    const next = { ...capabilities }
    for (const key of ['allowFileEdits', 'allowTerminal']) {
      if (!(key in body)) continue
      if (typeof body[key] !== 'boolean') return json({ ok: false, error: `${key} must be a boolean` }, 400)
      next[key] = body[key]
    }
    const previous = capabilities
    capabilities = next
    try {
      syncToolRegistrations()
    } catch (error) {
      capabilities = previous
      try { syncToolRegistrations() } catch { /* preserve the original failure */ }
      return json({ ok: false, error: String(error?.message ?? error) }, 500)
    }
    log(`agent capabilities: allowFileEdits=${capabilities.allowFileEdits}, allowTerminal=${capabilities.allowTerminal}`)
    return json({ ok: true, capabilities, tools: registeredToolNames })
  }

  const ownerSummary = () => owner === undefined
    ? undefined
    : { sessionId: owner.sessionId, workspace: owner.workspace, at: owner.at, generation: owner.generation }

  const routes = [
    { path: `${API}/status`, methods: ['GET'], fetch: async () => json({ ...manager.status(), owner: ownerSummary(), follow: followAgent, tool: registeredToolNames.length > 0, tools: registeredToolNames, capabilities: { allowFileEdits: capabilities.allowFileEdits, allowTerminal: capabilities.allowTerminal } }) },
    { path: `${API}/open`, methods: ['POST'], fetch: handleOpen },
    { path: `${API}/open-at`, methods: ['POST'], fetch: handleOpenAt },
    { path: `${API}/follow`, methods: ['GET', 'POST'], fetch: handleFollow },
    { path: `${API}/capabilities`, methods: ['GET', 'POST'], fetch: handleCapabilities },
    { path: `${API}/stop`, methods: ['POST'], fetch: async () => json(await manager.stop()) },
    { path: `${API}/events`, methods: ['GET'], fetch: handleEvents },
    { path: `${API}/ack`, methods: ['POST'], fetch: handleAck },
  ]
  const disposers = routes.map(route => connection.fetch.register({
    path: route.path,
    methods: route.methods,
    requestBody: 'buffered',
    fetch: route.fetch,
  }))

  if (typeof ctx.on === 'function') ctx.on('tools/result', handleToolResult)
  registerToolPolicy(ctx, {
    canUse: exec => {
      access.authorize(exec)
      if (manager.status().phase !== 'running') throw new Error('Code Server is not running')
      if (CODE_SERVER_FILE_EDIT_TOOLS.includes(exec.name) && !capabilities.allowFileEdits) {
        throw new Error('Code Server file-edit capability is disabled in the Code Server tab')
      }
      if (exec.name === CODE_SERVER_TERMINAL_TOOL && !capabilities.allowTerminal) {
        throw new Error('Code Server terminal capability is disabled in the Code Server tab')
      }
    },
  })

  const tools = ctx.get('tools') ?? ctx.tools
  if (tools !== undefined && typeof tools.register === 'function') {
    toolsRegistry = tools
    syncToolRegistrations()
    log(`registered tools: ${registeredToolNames.join(', ')}`)
  }

  ctx.effect(() => () => {
    for (const dispose of toolDisposers.values()) {
      try { dispose() } catch { /* the tools service may already be disposing */ }
    }
    toolDisposers.clear()
    registeredToolNames = []
    toolsRegistry = undefined
    for (const dispose of disposers) {
      try { Promise.resolve(dispose()).catch(() => {}) } catch { /* ignore */ }
    }
    return manager.stop()
  }, 'dsh-code-server lifecycle')

  log(`loaded; code-server ${version}, install dir ${installDir}`)
}
