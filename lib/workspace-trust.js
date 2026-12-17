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

function ensureSetting(userDataDir, key, value, overwrite = true) {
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
  if (settings[key] === value) return false
  if (!overwrite && Object.prototype.hasOwnProperty.call(settings, key)) return false
  settings[key] = value
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
  return true
}

/**
 * Disable Workspace Trust in code-server's own user settings. We use the
 * setting rather than --disable-workspace-trust; the CLI flag has been
 * observed to leave Git extension activation hanging in this setup.
 */
export function ensureWorkspaceTrustDisabled(userDataDir) {
  return ensureSetting(userDataDir, 'security.workspace.trust.enabled', false, true)
}

/**
 * Hide and disable VS Code's built-in AI features. This is the official
 * setting and also disables the bundled Copilot extensions. Keep an explicit
 * user value if one already exists, so the default remains overridable.
 */
export function ensureAIFeaturesDisabled(userDataDir) {
  return ensureSetting(userDataDir, 'chat.disableAIFeatures', true, false)
}

/**
 * Hide the now-empty secondary sidebar by default. The current workspace's
 * saved visibility can still override this; the bridge extension closes it
 * once on activation when AI features are disabled.
 */
export function ensureSecondarySideBarHidden(userDataDir) {
  return ensureSetting(userDataDir, 'workbench.secondarySideBar.defaultVisibility', 'hidden', false)
}
