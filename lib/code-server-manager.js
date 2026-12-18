import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import protocol from '../extension/shared/protocol.cjs'
import { listenGateway } from './gateway/index.js'
import { folderParameter } from './platform.js'
import { getFreePort, killProcessTree, sleep } from './process.js'

function token() {
  return randomBytes(24).toString('base64url')
}

/**
 * Owns the one code-server process of a DSH Host and its lifecycle state.
 *
 * The public surface is intentionally small: `open(workspace)` starts or
 * switches the shared process, `stop()` tears it down, `status()` returns a
 * snapshot and `log()` appends to the snapshot's log ring. Everything that
 * is not lifecycle (installation steps, gateway, bridge handlers, DSH
 * session/model access) is injected by the entry module.
 */
export function createCodeServerManager({
  version,
  provisioner,
  gatewayToken,
  bridgeToken,
  onEvent,
  onStopped = () => {},
  gatewayFactory = listenGateway,
  spawnImpl = spawn,
  getPort = getFreePort,
  kill = killProcessTree,
  fetchImpl = (...args) => fetch(...args),
  platform = process.platform,
  createToken = token,
  healthTimeoutMs = 30_000,
  healthPollMs = 250,
} = {}) {
  if (provisioner === undefined) throw new Error('createCodeServerManager requires a provisioner')

  const state = {
    phase: 'stopped',
    error: undefined,
    url: undefined,
    workspace: undefined,
    version,
    progress: undefined,
    logs: [],
    child: undefined,
    gateway: undefined,
    upstreamPort: undefined,
    startPromise: undefined,
    stopping: false,
    generation: 0,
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
      generation: state.generation,
    }
  }

  async function waitForHealth(child, port) {
    const deadline = Date.now() + healthTimeoutMs
    while (Date.now() < deadline) {
      if (state.child !== child || child.exitCode !== null) {
        throw new Error('code-server exited before becoming ready')
      }
      try {
        const response = await fetchImpl(`http://127.0.0.1:${port}/healthz`)
        if (response.ok) return
      } catch { /* not listening yet */ }
      await sleep(healthPollMs)
    }
    throw new Error(`code-server did not become ready within ${healthTimeoutMs / 1000} seconds`)
  }

  async function startServer(workspace) {
    state.phase = 'starting'
    state.error = undefined
    const runtime = await provisioner.provision({
      workspace,
      log,
      onProgress: message => { state.progress = message },
    })

    const upstreamPort = await getPort()
    const controlPort = await getPort()
    const gateway = await gatewayFactory({
      token: gatewayToken,
      bridgeToken,
      upstreamPort,
      onEvent,
      log,
    })
    state.gateway = gateway
    state.upstreamPort = upstreamPort
    state.workspace = workspace

    const controlToken = createToken()
    const child = spawnImpl(runtime.node, [
      runtime.root,
      '--bind-addr', `127.0.0.1:${upstreamPort}`,
      '--auth', 'none',
      '--locale', 'zh-cn',
      '--disable-telemetry',
      '--disable-update-check',
      '--user-data-dir', runtime.userDataDir,
      '--extensions-dir', runtime.extensionsDir,
      '--ignore-last-opened',
      workspace,
    ], {
      cwd: workspace,
      env: {
        ...process.env,
        [protocol.ENV_NAMES.eventUrl]: `${gateway.origin}/bridge/${bridgeToken}`,
        [protocol.ENV_NAMES.controlPort]: String(controlPort),
        [protocol.ENV_NAMES.controlToken]: controlToken,
      },
      detached: platform !== 'win32',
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
      await kill(child)
      state.child = undefined
      await gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.stopping = false
      throw error
    }
    state.phase = 'running'
    state.progress = undefined
    state.generation += 1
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
      await kill(state.child)
      state.child = undefined
      if (state.gateway !== undefined) await state.gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.url = undefined
      state.progress = undefined
      state.phase = 'stopped'
      state.error = undefined
      onStopped()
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
    })().catch(error => {
      state.phase = 'error'
      state.error = String(error?.message ?? error)
      throw error
    }).finally(() => { state.startPromise = undefined })
    return state.startPromise
  }

  return {
    open: ensureStarted,
    stop: stopServer,
    status: snapshot,
    log,
  }
}
