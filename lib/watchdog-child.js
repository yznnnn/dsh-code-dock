import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Return what the watchdog should do on this tick. */
export function watchdogTick({ parentPid, childPid, isAlive = processAlive } = {}) {
  if (!isAlive(parentPid)) return 'parent-gone'
  if (!isAlive(childPid)) return 'child-gone'
  return 'wait'
}

function runTaskkill(pid) {
  return new Promise(resolve => {
    const child = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    child.once('error', resolve)
    child.once('exit', resolve)
  })
}

async function killProcessGroup(pid, platform = process.platform) {
  if (platform === 'win32') {
    await runTaskkill(pid)
    return
  }
  try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } }
  await new Promise(resolve => setTimeout(resolve, 3000))
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
}

/**
 * Watch one Host/code-server pair. Exported so tests can drive it without
 * spawning real long-lived processes.
 */
export function runWatchdog({
  parentPid,
  childPid,
  isAlive = processAlive,
  killTree = pid => killProcessGroup(pid),
  intervalMs = 1000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  exit = code => process.exit(code),
} = {}) {
  let busy = false
  const timer = setIntervalImpl(async () => {
    if (busy) return
    const tick = watchdogTick({ parentPid, childPid, isAlive })
    if (tick === 'wait') return
    busy = true
    clearIntervalImpl(timer)
    try {
      if (tick === 'parent-gone') await killTree(childPid)
    } finally {
      exit(0)
    }
  }, intervalMs)
  return () => {
    clearIntervalImpl(timer)
  }
}

function main() {
  const parentPid = Number(process.argv[2])
  const childPid = Number(process.argv[3])
  if (!Number.isInteger(parentPid) || !Number.isInteger(childPid)) process.exit(2)
  runWatchdog({ parentPid, childPid })
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main()
