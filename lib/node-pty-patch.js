import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function vscodeBases() {
  const bases = []
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  if (local) bases.push(path.join(local, 'Programs', 'Microsoft VS Code'))
  if (process.env.ProgramFiles) bases.push(path.join(process.env.ProgramFiles, 'Microsoft VS Code'))
  if (process.env['ProgramFiles(x86)']) bases.push(path.join(process.env['ProgramFiles(x86)'], 'Microsoft VS Code'))
  return bases
}

function nodePtyCandidate(base) {
  return path.join(base, 'resources', 'app', 'node_modules.asar.unpacked', 'node-pty')
}

export function findSignedVSCodeNodePty(root, bases = vscodeBases()) {
  const target = path.join(root, 'lib', 'vscode', 'node_modules', 'node-pty')
  let version
  try {
    version = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')).version
  } catch {
    return undefined
  }
  for (const base of bases) {
    if (!existsSync(base)) continue
    const candidates = [nodePtyCandidate(base)]
    try {
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (entry.isDirectory()) candidates.unshift(nodePtyCandidate(path.join(base, entry.name)))
      }
    } catch { /* unreadable installation directory */ }
    for (const candidate of candidates) {
      try {
        const pkg = JSON.parse(readFileSync(path.join(candidate, 'package.json'), 'utf8'))
        if (pkg.version !== version) continue
        const release = path.join(candidate, 'build', 'Release')
        if (existsSync(path.join(release, 'conpty.node')) && existsSync(path.join(release, 'conpty_console_list.node'))) {
          return { directory: candidate, version }
        }
      } catch { /* not a VS Code node-pty installation */ }
    }
  }
  return undefined
}

/**
 * Some Windows Application Control policies reject code-server's unsigned
 * node-pty native modules. A locally installed VS Code ships the same
 * node-pty version with Microsoft-signed binaries. Reuse those locally; no
 * network download and no system policy change.
 */
export function patchNodePtyFromVSCode(root, { platform = process.platform, bases } = {}) {
  if (platform !== 'win32') return false
  const source = findSignedVSCodeNodePty(root, bases)
  if (source === undefined) return false
  const target = path.join(root, 'lib', 'vscode', 'node_modules', 'node-pty', 'build', 'Release')
  let changed = false
  for (const name of ['conpty.node', 'conpty_console_list.node']) {
    const from = path.join(source.directory, 'build', 'Release', name)
    const to = path.join(target, name)
    try {
      if (!existsSync(to) || statSync(to).size !== statSync(from).size) {
        copyFileSync(from, to)
        changed = true
      }
    } catch { /* leave the official binary in place */ }
  }
  return changed
}
