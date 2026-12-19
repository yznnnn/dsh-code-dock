import { randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

import protocol from './extension/shared/protocol.cjs'
import { generateCommitMessage, normalizeCommitMessageRequest } from './lib/commit-message.js'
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
import { statusError } from './lib/errors.js'
import { eventAcceptor } from './lib/event-routing.js'
import { SelectionEvents } from './lib/events.js'
import { changedLineRange, fileEditsFromToolResult } from './lib/follow-agent.js'
import { expandHome, normalizeVersion } from './lib/platform.js'
import { createRuntimeProvisioner } from './lib/runtime-provisioner.js'
import { createSessionModel } from './lib/session-model.js'

const API = protocol.API_PREFIX
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXTENSION_DIR = path.join(PACKAGE_DIR, 'extension')

export const inject = ['connection', 'tools']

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
  const connection = ctx.connection ?? ctx.get('connection')
  if (connection === undefined) throw new Error('dsh-code-server requires the connection service')

  const version = normalizeVersion(config.version ?? '4.150.0')
  const installDir = path.resolve(expandHome(config.installDir ?? path.join(os.homedir(), '.dsh', 'code-server')))
  const events = new SelectionEvents()
  const sessionModel = createSessionModel({
    getAgents: () => ctx.get('agents'),
    getLlm: () => ctx.get('llm'),
  })
  // Lease: the last visible Code Server tab that successfully opened the
  // shared process. It owns event delivery and the commit-message model.
  let owner
  // Follow the agent: after a successful edit/write/apply_patch in the owner
  // session, reveal the changed lines and its before/after diff in code-server.
  let followAgent = true
  let codeServerOpenRegistered = false
  const MAX_FOLLOW_DIFF_CHARS = 1_000_000
  let followQueue = Promise.resolve()

  const provisioner = createRuntimeProvisioner({ version, installDir, extensionDir: EXTENSION_DIR })
  const manager = createCodeServerManager({
    version,
    provisioner,
    gatewayToken: token(),
    bridgeToken: token(),
    onEvent: async (payload, options = {}) => {
      if (payload?.type === protocol.MESSAGE_TYPES.generateCommitMessage) {
        return handleGenerateCommitMessage(payload, options.signal)
      }
      events.publish({
        ...protocol.normalizeSelection(payload),
        workspace: manager.status().workspace,
        clientId: owner?.clientId,
      })
    },
    onStopped: () => {
      owner = undefined
      events.clear()
    },
  })
  const log = manager.log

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
    try {
      const result = await manager.open(workspace)
      owner = { sessionId: requestedSessionId, clientId, workspace, at: Date.now() }
      return json(result)
    } catch (error) {
      const failed = manager.status()
      return json({ ...failed, ok: false, error: failed.error ?? String(error?.message ?? error) }, 500)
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
    const workspace = url.searchParams.get('workspace') || undefined
    const subscriberId = clientId ?? 'anonymous'
    const pending = await events.poll({
      subscriberId,
      after: Number.isFinite(after) ? after : 0,
      waitMs: wait,
      signal: request.signal,
      accept: eventAcceptor({ clientId, workspace }),
    })
    return json({ ok: true, events: pending, acked: events.cursorFor(subscriberId) })
  }

  async function handleAck(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    const subscriberId = typeof body?.clientId === 'string' && body.clientId !== '' ? body.clientId : 'anonymous'
    events.ack(subscriberId, Number(body?.seq))
    return json({ ok: true })
  }

  const ownerSummary = () => owner === undefined
    ? undefined
    : { sessionId: owner.sessionId, workspace: owner.workspace, at: owner.at }

  const routes = [
    { path: `${API}/status`, methods: ['GET'], fetch: async () => json({ ...manager.status(), owner: ownerSummary(), follow: followAgent, tool: codeServerOpenRegistered }) },
    { path: `${API}/open`, methods: ['POST'], fetch: handleOpen },
    { path: `${API}/open-at`, methods: ['POST'], fetch: handleOpenAt },
    { path: `${API}/follow`, methods: ['GET', 'POST'], fetch: handleFollow },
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

  const tools = ctx.get('tools') ?? ctx.tools
  if (tools !== undefined && typeof tools.register === 'function') {
    ctx.effect(() => tools.register(createCodeServerOpenTool({ manager, getOwner: () => owner })), 'code-server open tool')
    ctx.effect(() => tools.register(createCodeServerContextTool({ manager, getOwner: () => owner })), 'code-server context tool')
    ctx.effect(() => tools.register(createCodeServerDefinitionTool({ manager, getOwner: () => owner })), 'code-server definition tool')
    ctx.effect(() => tools.register(createCodeServerReferencesTool({ manager, getOwner: () => owner })), 'code-server references tool')
    ctx.effect(() => tools.register(createCodeServerSymbolsTool({ manager, getOwner: () => owner })), 'code-server symbols tool')
    ctx.effect(() => tools.register(createCodeServerTerminalTool({ manager, getOwner: () => owner })), 'code-server terminal tool')
    ctx.effect(() => tools.register(createCodeServerFormatTool({ manager, getOwner: () => owner })), 'code-server format tool')
    ctx.effect(() => tools.register(createCodeServerRenameTool({ manager, getOwner: () => owner })), 'code-server rename tool')
    ctx.effect(() => tools.register(createCodeServerOrganizeImportsTool({ manager, getOwner: () => owner })), 'code-server organize imports tool')
    codeServerOpenRegistered = true
    log('registered tools: code_server_open, code_server_context, code_server_definition, code_server_references, code_server_symbols, code_server_terminal, code_server_format, code_server_rename, code_server_organize_imports')
  }

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try { Promise.resolve(dispose()).catch(() => {}) } catch { /* ignore */ }
    }
    return manager.stop()
  }, 'dsh-code-server lifecycle')

  log(`loaded; code-server ${version}, install dir ${installDir}`)
}
