import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function getFreePort() {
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

export function runCommand(command, args, options = {}) {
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

export function waitForExit(child, timeoutMs = 5000) {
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

export async function killProcessTree(child) {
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
