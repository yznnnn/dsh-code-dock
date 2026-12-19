import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./watchdog-child.js', import.meta.url))

/**
 * Start a small detached process that reaps code-server if this DSH Host dies.
 * The watchdog is a sibling of code-server, not a descendant, so a normal
 * stop of code-server does not take the watchdog down before it can observe
 * an unclean Host exit.
 */
export function startWatchdog({
  parentPid = process.pid,
  childPid,
  spawnImpl = spawn,
  execPath = process.execPath,
  platform = process.platform,
  env = process.env,
} = {}) {
  if (!Number.isInteger(parentPid) || !Number.isInteger(childPid)) return undefined
  try {
    const watchdog = spawnImpl(execPath, [SCRIPT, String(parentPid), String(childPid)], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      detached: platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
    })
    watchdog.on?.('error', () => {})
    watchdog.unref?.()
    return watchdog
  } catch {
    return undefined
  }
}
