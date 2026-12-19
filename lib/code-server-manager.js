import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import protocol from '../extension/shared/protocol.cjs'
import { statusError } from './errors.js'
import { listenGateway } from './gateway/index.js'
import { folderParameter } from './platform.js'
import { getFreePort, killProcessTree, sleep } from './process.js'
import { startWatchdog } from './watchdog.js'

function token() {
  return randomBytes(24).toString('base64url')
}

/**
 * Owns the one code-server process of a DSH Host and its lifecycle state.
 *
 * The public surface is intentionally small: `open(workspace)` starts or
 * reuses the shared process (a different workspace needs explicit switching),
 * `stop()` tears it down, `status()` returns a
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
  requestTimeoutMs = 30_000,
  supervise = true,
  watchdogFactory = startWatchdog,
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
    watchdog: undefined,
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
  let stopEpoch = 0
  let activeStartController
  let requestAbort = new AbortController()

  function cancelledError(message = 'Code Server start was cancelled') {
    const error = new Error(message)
    error.name = 'AbortError'
    error.code = 'CODE_SERVER_START_CANCELLED'
    return error
  }

  function isCancelled(error) {
    return error?.name === 'AbortError' || error?.code === 'CODE_SERVER_START_CANCELLED'
  }

  function throwIfAborted(signal) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : cancelledError()
  }

  function stopWatchdog() {
    const watchdog = state.watchdog
    state.watchdog = undefined
    if (watchdog !== undefined && watchdog.exitCode === null) {
      try { watchdog.kill() } catch { /* already gone */ }
    }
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

  async function waitForHealth(child, port, signal) {
    const deadline = Date.now() + healthTimeoutMs
    while (Date.now() < deadline) {
      throwIfAborted(signal)
      if (state.child !== child || child.exitCode !== null) {
        throw new Error(state.error ?? 'code-server exited before becoming ready')
      }
      try {
        const response = await fetchImpl(`http://127.0.0.1:${port}/healthz`, { signal })
        if (response.ok) return
      } catch (error) {
        if (signal?.aborted) throw error
        /* not listening yet */
      }
      await sleep(healthPollMs)
    }
    throw new Error(`code-server did not become ready within ${healthTimeoutMs / 1000} seconds`)
  }

  async function startServer(workspace, signal) {
    state.phase = 'starting'
    state.error = undefined
    let gateway
    let child
    try {
      throwIfAborted(signal)
      const runtime = await provisioner.provision({
        workspace,
        log,
        signal,
        onProgress: message => { state.progress = message },
      })
      throwIfAborted(signal)

      const upstreamPort = await getPort()
      const controlPort = await getPort()
      gateway = await gatewayFactory({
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
      throwIfAborted(signal)
      child = spawnImpl(runtime.node, [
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
        signal,
      })
      state.child = child
      child.stdout.on('data', chunk => log(chunk.toString().trimEnd()))
      child.stderr.on('data', chunk => log(chunk.toString().trimEnd()))
      child.once('error', error => {
        if (state.child !== child) return
        state.child = undefined
        state.phase = 'error'
        state.error = String(error?.message ?? error)
        state.url = undefined
        requestAbort.abort(statusError(409, 'Code Server failed while a request was in flight'))
        stopWatchdog()
        const activeGateway = state.gateway
        state.gateway = undefined
        activeGateway?.close().catch(() => {})
      })
      child.once('exit', (code, exitSignal) => {
        if (state.child !== child) return
        state.child = undefined
        state.phase = 'error'
        state.error = `code-server exited (code=${code}, signal=${exitSignal})`
        state.url = undefined
        requestAbort.abort(statusError(409, 'Code Server exited while a request was in flight'))
        stopWatchdog()
        const activeGateway = state.gateway
        state.gateway = undefined
        activeGateway?.close().catch(() => {})
        onStopped()
      })
      if (supervise) {
        state.watchdog = watchdogFactory({ parentPid: process.pid, childPid: child.pid, platform })
      }
      state.phase = 'starting'
      state.progress = 'waiting for code-server health'
      await waitForHealth(child, upstreamPort, signal)
      throwIfAborted(signal)
    } catch (error) {
      const cancelled = isCancelled(error) || signal?.aborted === true
      stopWatchdog()
      state.child = undefined
      if (child !== undefined) await kill(child)
      if (gateway !== undefined) await gateway.close()
      state.gateway = undefined
      state.upstreamPort = undefined
      state.controlPort = undefined
      state.controlToken = undefined
      state.url = undefined
      state.progress = undefined
      if (cancelled) {
        state.phase = 'stopped'
        state.error = undefined
        throw isCancelled(error) ? error : (signal?.reason ?? cancelledError())
      }
      state.phase = 'error'
      state.error = String(error?.message ?? error)
      throw error
    }
    state.phase = 'running'
    state.progress = undefined
    state.generation += 1
    requestAbort = new AbortController()
    state.url = `${gateway.origin}/g/${gatewayToken}/?folder=${encodeURIComponent(folderParameter(workspace))}`
    log(`ready for ${workspace}`)
    return snapshot()
  }

  async function stopCurrent() {
    requestAbort.abort(statusError(409, 'Code Server stopped while the request was in flight'))
    stopWatchdog()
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
    state.workspace = undefined
    onStopped()
    return snapshot()
  }

  function open(workspace, { switchWorkspace = false } = {}) {
    const epoch = stopEpoch
    return enqueue(async () => {
      if (epoch !== stopEpoch) throw cancelledError()
      if (state.phase === 'running' && state.workspace === workspace && state.url !== undefined) {
        return snapshot()
      }
      if (state.phase === 'running' && state.workspace !== workspace && !switchWorkspace) {
        throw statusError(
          409,
          `Code Server is running in another workspace (${state.workspace}); switching requires explicit confirmation`,
          'WORKSPACE_SWITCH_REQUIRED',
        )
      }
      if (state.phase === 'running' || state.phase === 'starting') await stopCurrent()
      if (epoch !== stopEpoch) throw cancelledError()
      const controller = new AbortController()
      activeStartController = controller
      try {
        return await startServer(workspace, controller.signal)
      } catch (error) {
        if (isCancelled(error) || controller.signal.aborted) {
          state.phase = 'stopped'
          state.error = undefined
          throw isCancelled(error) ? error : (controller.signal.reason ?? cancelledError())
        }
        state.phase = 'error'
        state.error = String(error?.message ?? error)
        throw error
      } finally {
        if (activeStartController === controller) activeStartController = undefined
      }
    })
  }

  function stop() {
    stopEpoch += 1
    if (activeStartController !== undefined) {
      activeStartController.abort(cancelledError('Code Server start was stopped'))
    }
    return enqueue(async () => {
      await stopCurrent()
      return snapshot()
    })
  }

  /**
   * Send one request to the VS Code extension's token-protected control
   * server and return its `result` (undefined for commands). Only valid
   * while the current generation runs.
   *
   * @param type - the request type the extension accepts (`open`, `diff`, `state`).
   * @param params - the request's parameters.
   */
  async function editorRequest(type, params = {}, { signal, timeoutMs = requestTimeoutMs } = {}) {
    if (state.phase !== 'running' || state.controlPort === undefined || state.controlToken === undefined) {
      throw statusError(409, 'Code Server is not running')
    }
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : cancelledError()
    const timeout = AbortSignal.timeout(timeoutMs)
    const requestSignal = AbortSignal.any([
      requestAbort.signal,
      ...(signal === undefined ? [] : [signal]),
      timeout,
    ])
    let response
    try {
      response = await fetchImpl(`http://127.0.0.1:${state.controlPort}/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-token': state.controlToken },
        body: JSON.stringify({ type, ...params }),
        signal: requestSignal,
      })
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error
      if (requestAbort.signal.aborted) throw requestAbort.signal.reason
      if (timeout.aborted) throw statusError(504, `Code Server request timed out after ${timeoutMs} ms`, 'CODE_SERVER_REQUEST_TIMEOUT')
      throw statusError(503, `Code Server extension is unavailable: ${String(error?.message ?? error)}`)
    }
    let data
    try {
      data = await response.json()
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error
      if (requestAbort.signal.aborted) throw requestAbort.signal.reason
      if (timeout.aborted) throw statusError(504, `Code Server request timed out after ${timeoutMs} ms`, 'CODE_SERVER_REQUEST_TIMEOUT')
      data = undefined
    }
    if (!response.ok || data?.ok === false) {
      throw statusError(502, data?.error ?? `Code Server extension returned HTTP ${response.status}`)
    }
    return data?.result
  }

  return {
    open,
    stop,
    editorRequest,
    status: snapshot,
    log,
  }
}
