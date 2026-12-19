import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

import { statusError } from './errors.js'

export function sessionIdOf(exec) {
  return exec?.agent?.session?.id ?? exec?.agent?.id
}

/**
 * Whether `sessionId` is the editor owner or a DSH subagent below it.
 * DSH records the spawning session in `session.header.parentSession`; walking
 * that chain makes delegation explicit without granting unrelated sessions.
 */
export function isOwnerOrDescendant(ownerSessionId, sessionId, getAgent) {
  if (typeof ownerSessionId !== 'string' || ownerSessionId === '') return false
  if (typeof sessionId !== 'string' || sessionId === '') return false
  const lookup = typeof getAgent === 'function'
    ? getAgent
    : id => getAgent?.get?.(id)
  const seen = new Set()
  let current = sessionId
  while (typeof current === 'string' && current !== '' && !seen.has(current)) {
    if (current === ownerSessionId) return true
    seen.add(current)
    const header = lookup(current)?.session?.header
    if (header?.origin !== 'subagent' || typeof header.parentSession !== 'string') return false
    current = header.parentSession
  }
  return false
}

function canonicalPath(target) {
  let current = path.resolve(target)
  const tail = []
  while (!existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    tail.unshift(path.basename(current))
    current = parent
  }
  let base
  try { base = realpathSync.native(current) } catch { base = current }
  return path.resolve(base, ...tail)
}

export function isWithinWorkspace(workspace, file) {
  if (typeof workspace !== 'string' || workspace === '' || typeof file !== 'string' || file === '') return false
  try {
    const root = canonicalPath(workspace)
    const target = canonicalPath(path.isAbsolute(file) ? file : path.resolve(root, file))
    const relative = path.relative(root, target)
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  } catch {
    return false
  }
}

export function resolveWorkspacePath(workspace, requested) {
  if (typeof workspace !== 'string' || workspace === '') throw statusError(409, 'Code Server has no active workspace')
  if (typeof requested !== 'string' || requested.trim() === '') throw statusError(400, 'path is required')
  const root = canonicalPath(workspace)
  const candidate = path.isAbsolute(requested) ? path.resolve(requested) : path.resolve(root, requested)
  const target = canonicalPath(candidate)
  const relative = path.relative(root, target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw statusError(403, 'Path is outside the Code Server workspace')
  }
  // Check the canonical target, but return the caller-visible path so VS Code's
  // workspace folder guard still recognizes files under a symlinked workspace.
  return candidate
}

/**
 * Resolve the current Code Server lease for a DSH tool call.
 *
 * The lease is authorization, not just "which tab opened last": unrelated
 * sessions are denied, while the owner's descendant subagents inherit access.
 */
export function createEditorAccess({ getOwner, getAgents = () => undefined }) {
  function authorize(exec) {
    const sessionId = sessionIdOf(exec)
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw statusError(403, 'Code Server tools require a DSH agent session')
    }
    const current = getOwner()
    if (current?.sessionId === undefined) {
      throw statusError(409, 'Code Server is not open. Ask the user to open the Code Server tab in the sidebar first.')
    }
    if (!isOwnerOrDescendant(current.sessionId, sessionId, id => getAgents()?.get?.(id))) {
      throw statusError(403, 'Code Server belongs to another DSH session')
    }
    return current
  }
  return { authorize, getOwner }
}
