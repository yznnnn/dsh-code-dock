import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function stripJsonComments(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]
    if (inString) {
      out += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    if (char === '/' && next === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n') i++
      i--
      continue
    }
    if (char === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      continue
    }
    out += char
  }
  return out.replace(/,\s*([}\]])/g, '$1')
}

/**
 * Disable Workspace Trust in code-server's own user settings. We use the
 * setting rather than --disable-workspace-trust; the CLI flag has been
 * observed to leave Git extension activation hanging in this setup.
 */
export function ensureWorkspaceTrustDisabled(userDataDir) {
  const directory = path.join(userDataDir, 'User')
  const file = path.join(directory, 'settings.json')
  mkdirSync(directory, { recursive: true })
  let settings = {}
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(stripJsonComments(readFileSync(file, 'utf8')))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
      settings = parsed
    } catch {
      return false
    }
  }
  if (settings['security.workspace.trust.enabled'] === false) return false
  settings['security.workspace.trust.enabled'] = false
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
  return true
}
