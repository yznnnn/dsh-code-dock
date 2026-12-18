import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import protocol from '../extension/shared/protocol.cjs'
import { statusError } from './errors.js'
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
    controlPort: undefined,
    controlToken: undefined,
    generation: 0,
  }

  // Lifecycle commands (open/stop) run one at a time, in call order. This is
  // the single source of mutual exclusion: a stop that is tearing down the
  // process cannot race an open into returning the dead URL, and an open that
  // arrives while a stop is in flight waits for that stop before starting.
  let queue = Promise.resolve()
  function enqueue(task) {
    const run = queue.then(task)
    queue = run.then(() => undefined, () => undefined)
    return run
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
    state.controlPort = controlPort
    state.controlToken = controlToken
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
      state.phase = 'error'
      state.error = `code-server exited (code=${code}, signal=${signal})`
      state.url = undefined
      state.upstreamPort = undefined
      state.controlPort = undefined
      state.controlToken = undefined
      const gateway = state.gateway
      state.gateway = undefined
      gateway?.close().catch(() => {})
    })
    state.phase = 'starting'
    state.progress = 'waiting for code-server health'
    try {
      await waitForHealth(child, upstreamPort)
    } catch (error) {
      state.error = error.message
      state.phase = 'error'
      state.child = undefined
      await kill(child)
      await gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.controlPort = undefined
      state.controlToken = undefined
      throw error
    }
    state.phase = 'running'
    state.progress = undefined
    state.generation += 1
    state.url = `${gateway.origin}/g/${gatewayToken}/?folder=${encodeURIComponent(folderParameter(workspace))}`
    log(`ready for ${workspace}`)
    return snapshot()
  }

  async function stopCurrent() {
    const child = state.child
    state.child = undefined
    if (child !== undefined) await kill(child)
    if (state.gateway !== undefined) await state.gateway.close()
    state.gateway = undefined
    state.upstreamPort = undefined
    state.controlPort = undefined
    state.controlToken = undefined
    state.url = undefined
    state.progress = undefined
    state.phase = 'stopped'
    state.error = undefined
    onStopped()
    return snapshot()
  }

  function open(workspace) {
    return enqueue(async () => {
      if (state.phase === 'running' && state.workspace === workspace && state.url !== undefined) {
        return snapshot()
      }
      if (state.phase === 'running' || state.phase === 'starting') await stopCurrent()
      try {
        return await startServer(workspace)
      } catch (error) {
        state.phase = 'error'
        state.error = String(error?.message ?? error)
        throw error
      }
    })
  }

  function stop() {
    return enqueue(async () => {
      await stopCurrent()
      return snapshot()
    })
  }

  /** POST one command to the VS Code extension's token-protected control server. */
  async function controlRequest(route, payload) {
    if (state.phase !== 'running' || state.controlPort === undefined || state.controlToken === undefined) {
      throw statusError(409, 'Code Server is not running')
    }
    let response
    try {
      response = await fetchImpl(`http://127.0.0.1:${state.controlPort}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-token': state.controlToken },
        body: JSON.stringify(payload),
      })
    } catch (error) {
      throw statusError(503, `Code Server extension is unavailable: ${String(error?.message ?? error)}`)
    }
    let data
    try { data = await response.json() } catch { data = undefined }
    if (!response.ok || data?.ok === false) {
      throw statusError(502, data?.error ?? `Code Server extension returned HTTP ${response.status}`)
    }
    return { ok: true }
  }

  /**
   * Ask the VS Code extension to open one file at a line. Only valid while
   * the current generation runs.
   */
  async function openAt(targetPath, line = 1, endLine = line) {
    return controlRequest('/open', { path: targetPath, line, endLine })
  }

  /**
   * Ask the VS Code extension to open a before/after diff editor for one file.
   */
  async function openDiff(targetPath, before, after) {
    return controlRequest('/diff', { path: targetPath, before, after })
  }

  return {
    open,
    stop,
    openAt,
    openDiff,
    status: snapshot,
    log,
  }
}
