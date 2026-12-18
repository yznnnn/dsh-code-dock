import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { generateCommitMessage, normalizeCommitMessageRequest } from './lib/commit-message.js'
import { missingDefaultExtensions } from './lib/default-extensions.js'
import { ensureCodeServer } from './lib/download.js'
import { SelectionEvents } from './lib/events.js'
import { listenGateway } from './lib/gateway.js'
import { ensureLanguagePackRegistered } from './lib/language-pack.js'
import { patchNodePtyFromVSCode } from './lib/node-pty-patch.js'
import { folderParameter, nodeExecutable, normalizeVersion } from './lib/platform.js'
import { createVsixFromDirectory } from './lib/vsix.js'
import {
  ensureAIFeaturesDisabled,
  ensureSecondarySideBarHidden,
  ensureWorkspaceTrustDisabled,
} from './lib/workspace-trust.js'

const API = '/api/dsh-code-server'
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXTENSION_DIR = path.join(PACKAGE_DIR, 'extension')
const EXTENSION_ID = 'local.dsh-code-bridge'

export const inject = ['connection']

function token() {
  return randomBytes(24).toString('base64url')
}

function expandHome(value) {
  if (value === '~') return os.homedir()
  if (String(value).startsWith('~/') || String(value).startsWith('~\\')) {
    return path.join(os.homedir(), String(value).slice(2))
  }
  return String(value)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk.toString() })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.once('error', reject)
    child.once('exit', code => {
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`${path.basename(command)} exited with ${code}: ${stderr.trim() || stdout.trim()}`))
    })
  })
}

function waitForExit(child, timeoutMs = 5000) {
  if (child === undefined || child.exitCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      child.off('exit', done)
      resolve()
    }, timeoutMs)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    child.once('exit', done)
  })
}

async function killProcessTree(child) {
  if (child === undefined || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try {
      await runCommand('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      try { child.kill() } catch { /* ignore */ }
    }
    await waitForExit(child, 3000)
    return
  }
  try { process.kill(-child.pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch { /* ignore */ } }
  await waitForExit(child, 5000)
  if (child.exitCode === null) {
    try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* ignore */ } }
    await waitForExit(child, 2000)
  }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function statusError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function normalizeSelection(payload) {
  if (payload === null || typeof payload !== 'object' || payload.type !== 'selection') {
    throw new Error('Unsupported bridge event')
  }
  const text = String(payload.text ?? '')
  if (text.trim() === '') throw new Error('Selection is empty')
  const absolutePath = String(payload.absolutePath ?? '')
  if (absolutePath === '') throw new Error('Selection has no file path')
  const startLine = Number(payload.startLine)
  const endLine = Number(payload.endLine)
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new Error('Selection has an invalid line range')
  }
  return {
    type: 'selection',
    text,
    absolutePath,
    relativePath: String(payload.relativePath ?? path.basename(absolutePath)),
    startLine,
    endLine,
    languageId: String(payload.languageId ?? ''),
    documentVersion: Number(payload.documentVersion) || 0,
  }
}

export function apply(ctx, config = {}) {
  const connection = ctx.connection ?? ctx.get('connection')
  if (connection === undefined) throw new Error('dsh-code-server requires the connection service')

  const version = normalizeVersion(config.version ?? '4.150.0')
  const installDir = path.resolve(expandHome(config.installDir ?? path.join(os.homedir(), '.dsh', 'code-server')))
  const dataDir = path.join(installDir, 'data')
  const userDataDir = path.join(dataDir, 'user-data')
  const extensionsDir = path.join(dataDir, 'extensions')
  const gatewayToken = token()
  const bridgeToken = token()
  const events = new SelectionEvents()
  const state = {
    phase: 'stopped',
    error: undefined,
    url: undefined,
    workspace: undefined,
    sessionId: undefined,
    version,
    progress: undefined,
    logs: [],
    child: undefined,
    gateway: undefined,
    upstreamPort: undefined,
    startPromise: undefined,
    stopping: false,
  }

  function log(message) {
    const line = `[dsh-code-server] ${message}`
    console.log(line)
    state.logs.push(line)
    if (state.logs.length > 40) state.logs.splice(0, state.logs.length - 40)
  }

  function snapshot() {
    return {
      ok: true,
      phase: state.phase,
      error: state.error,
      url: state.url,
      workspace: state.workspace,
      version: state.version,
      progress: state.progress,
      logs: state.logs.slice(-10),
    }
  }

  async function ensureExtensionInstalled(root, workspace) {
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(extensionsDir, { recursive: true })
    const extensionPackage = JSON.parse(readFileSync(path.join(EXTENSION_DIR, 'package.json'), 'utf8'))
    const marker = path.join(extensionsDir, '.dsh-code-bridge.version')
    const expected = `${extensionPackage.version}:${version}`
    const installed = readdirSync(extensionsDir).some(name => name.startsWith(`${EXTENSION_ID}-`))
    let markerValue
    try { markerValue = readFileSync(marker, 'utf8').trim() } catch { /* missing */ }
    if (installed && markerValue === expected) return

    mkdirSync(path.join(dataDir, 'tmp'), { recursive: true })
    const vsix = path.join(dataDir, 'tmp', 'dsh-code-bridge.vsix')
    createVsixFromDirectory(EXTENSION_DIR, vsix)
    const args = [
      '--install-extension', vsix,
      '--force',
      '--user-data-dir', userDataDir,
      '--extensions-dir', extensionsDir,
      '--disable-telemetry',
      '--disable-update-check',
    ]
    log(`installing VSIX ${extensionPackage.version}`)
    await runCommand(nodeExecutable(root), [root, ...args], { cwd: workspace })
    writeFileSync(marker, expected, { mode: 0o600 })
    rmSync(vsix, { force: true })
  }

  async function ensureDefaultExtensions(root, workspace) {
    for (const extension of missingDefaultExtensions(readdirSync(extensionsDir))) {
      log(`installing default extension ${extension.id}`)
      try {
        await runCommand(nodeExecutable(root), [
          root,
          '--install-extension', extension.id,
          '--force',
          '--user-data-dir', userDataDir,
          '--extensions-dir', extensionsDir,
          '--disable-telemetry',
          '--disable-update-check',
        ], { cwd: workspace })
        log(`installed default extension ${extension.id}`)
      } catch (error) {
        log(`failed to install default extension ${extension.id}: ${error.message}`)
      }
    }
  }

  async function waitForHealth(child, port) {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (state.child !== child || child.exitCode !== null) {
        throw new Error('code-server exited before becoming ready')
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/healthz`)
        if (response.ok) return
      } catch { /* not listening yet */ }
      await sleep(250)
    }
    throw new Error('code-server did not become ready within 30 seconds')
  }

  async function startServer(workspace) {
    state.phase = 'starting'
    state.error = undefined
    state.progress = 'checking code-server installation'
    const installed = await ensureCodeServer({
      version,
      installDir,
      log,
      onProgress: (bytes, total) => {
        state.progress = total > 0 ? `downloading code-server ${Math.floor(bytes * 100 / total)}%` : `downloading code-server (${Math.floor(bytes / 1024 / 1024)} MiB)`
      },
    })
    state.progress = 'preparing code-server'
    try {
      if (process.platform !== 'win32') chmodSync(nodeExecutable(installed.root), 0o755)
    } catch { /* tar normally preserves executable bits */ }
    if (patchNodePtyFromVSCode(installed.root)) log('using Microsoft-signed node-pty binaries from local VS Code')
    await ensureExtensionInstalled(installed.root, workspace)
    await ensureDefaultExtensions(installed.root, workspace)
    if (ensureLanguagePackRegistered(userDataDir, extensionsDir)) log('registered Chinese language pack')
    if (ensureWorkspaceTrustDisabled(userDataDir)) log('workspace trust disabled in code-server user settings')
    if (ensureAIFeaturesDisabled(userDataDir)) log('code-server built-in AI features disabled in user settings')
    if (ensureSecondarySideBarHidden(userDataDir)) log('secondary sidebar hidden by default in code-server user settings')

    const upstreamPort = await getFreePort()
    const controlPort = await getFreePort()
    const gateway = await listenGateway({
      token: gatewayToken,
      bridgeToken,
      upstreamPort,
      onEvent: async (payload, options = {}) => {
        if (payload?.type === 'generateCommitMessage') {
          return handleGenerateCommitMessage(payload, options.signal)
        }
        events.publish(normalizeSelection(payload))
      },
      log,
    })
    state.gateway = gateway
    state.upstreamPort = upstreamPort
    state.workspace = workspace

    const controlToken = token()
    const child = spawn(nodeExecutable(installed.root), [
      installed.root,
      '--bind-addr', `127.0.0.1:${upstreamPort}`,
      '--auth', 'none',
      '--locale', 'zh-cn',
      '--disable-telemetry',
      '--disable-update-check',
      '--user-data-dir', userDataDir,
      '--extensions-dir', extensionsDir,
      '--ignore-last-opened',
      workspace,
    ], {
      cwd: workspace,
      env: {
        ...process.env,
        DSH_CODE_SERVER_EVENT_URL: `${gateway.origin}/bridge/${bridgeToken}`,
        DSH_CODE_SERVER_CONTROL_PORT: String(controlPort),
        DSH_CODE_SERVER_CONTROL_TOKEN: controlToken,
      },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    state.child = child
    child.stdout.on('data', chunk => log(chunk.toString().trimEnd()))
    child.stderr.on('data', chunk => log(chunk.toString().trimEnd()))
    child.once('exit', (code, signal) => {
      if (state.child !== child) return
      state.child = undefined
      if (state.stopping) return
      state.phase = 'error'
      state.error = `code-server exited (code=${code}, signal=${signal})`
      state.url = undefined
      state.upstreamPort = undefined
      const gateway = state.gateway
      state.gateway = undefined
      gateway?.close().catch(() => {})
    })
    state.phase = 'starting'
    state.progress = 'waiting for code-server health'
    try {
      await waitForHealth(child, upstreamPort)
    } catch (error) {
      state.stopping = true
      state.error = error.message
      state.phase = 'error'
      await killProcessTree(child)
      state.child = undefined
      await gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.stopping = false
      throw error
    }
    state.phase = 'running'
    state.progress = undefined
    state.url = `${gateway.origin}/g/${gatewayToken}/?folder=${encodeURIComponent(folderParameter(workspace))}`
    log(`ready for ${workspace}`)
    return snapshot()
  }

  async function stopServer(waitForStart = true) {
    state.stopping = true
    try {
      if (waitForStart && state.startPromise !== undefined) {
        try { await state.startPromise } catch { /* already recorded */ }
      }
      await killProcessTree(state.child)
      state.child = undefined
      if (state.gateway !== undefined) await state.gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.url = undefined
      state.sessionId = undefined
      state.progress = undefined
      state.phase = 'stopped'
      state.error = undefined
      events.clear()
    } finally {
      state.stopping = false
    }
    return snapshot()
  }

  function ensureStarted(workspace) {
    if (state.phase === 'running' && state.workspace === workspace && state.url !== undefined) {
      return Promise.resolve(snapshot())
    }
    if (state.startPromise !== undefined) {
      if (state.workspace === workspace) return state.startPromise
      return state.startPromise.then(() => ensureStarted(workspace))
    }
    const previous = state.phase === 'running' || state.phase === 'starting'
    state.startPromise = (async () => {
      if (previous) await stopServer(false)
      return startServer(workspace)
    })().finally(() => { state.startPromise = undefined })
    return state.startPromise
  }

  async function handleOpen(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    const workspace = body?.cwd
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || !existsSync(workspace) || !statSync(workspace).isDirectory()) {
      return json({ ok: false, error: 'cwd must be an existing absolute directory' }, 400)
    }
    const sessionId = typeof body?.sessionId === 'string' && body.sessionId.length > 0 && body.sessionId.length <= 200
      ? body.sessionId
      : undefined
    try {
      const result = await ensureStarted(workspace)
      state.sessionId = sessionId
      return json(result)
    } catch (error) {
      state.phase = 'error'
      state.error = String(error?.message ?? error)
      return json({ ...snapshot(), ok: false, error: state.error }, 500)
    }
  }

  async function handleGenerateCommitMessage(payload, signal) {
    const request = normalizeCommitMessageRequest(payload)
    if (state.sessionId === undefined) {
      throw statusError(409, 'No DSH session is associated with the open code-server window')
    }
    const agents = ctx.get('agents')
    const agent = agents?.get?.(state.sessionId)
    if (agent === undefined) {
      throw statusError(409, 'The DSH session that opened code-server is no longer active')
    }
    const selection = agent.model?.current?.()
    if (selection === undefined) {
      throw statusError(409, 'The current DSH session has no model selected')
    }
    const llm = ctx.get('llm')
    if (llm === undefined) {
      throw statusError(503, 'The DSH LLM service is unavailable')
    }
    const timeout = AbortSignal.timeout(120_000)
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let message
    try {
      message = await generateCommitMessage({
        llm,
        selection,
        request,
        sessionId: state.sessionId,
        signal: requestSignal,
      })
    } catch (error) {
      if (timeout.aborted) throw statusError(504, 'Commit message generation timed out')
      throw error
    }
    log(`generated commit message with ${selection.provider}/${selection.model}`)
    return { ok: true, message }
  }

  async function handleEvents(request) {
    const url = new URL(request.url, 'http://localhost')
    const after = Number(url.searchParams.get('after') ?? 0)
    const wait = Number(url.searchParams.get('wait') ?? 20_000)
    const pending = await events.poll(Number.isFinite(after) ? after : 0, wait, request.signal)
    return json({ ok: true, events: pending, acked: events.acked })
  }

  async function handleAck(request) {
    let body
    try { body = await request.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
    events.ack(Number(body?.seq))
    return json({ ok: true })
  }

  const routes = [
    { path: `${API}/status`, methods: ['GET'], fetch: async () => json(snapshot()) },
    { path: `${API}/open`, methods: ['POST'], fetch: handleOpen },
    { path: `${API}/stop`, methods: ['POST'], fetch: async () => json(await stopServer()) },
    { path: `${API}/events`, methods: ['GET'], fetch: handleEvents },
    { path: `${API}/ack`, methods: ['POST'], fetch: handleAck },
  ]
  const disposers = routes.map(route => connection.fetch.register({
    path: route.path,
    methods: route.methods,
    requestBody: 'buffered',
    fetch: route.fetch,
  }))

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try { Promise.resolve(dispose()).catch(() => {}) } catch { /* ignore */ }
    }
    return stopServer()
  }, 'dsh-code-server lifecycle')

  log(`loaded; code-server ${version}, install dir ${installDir}`)
}
