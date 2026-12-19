import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createEditorAccess,
  isOwnerOrDescendant,
  isWithinWorkspace,
  resolveWorkspacePath,
} from '../lib/editor-access.js'

function agent(id, header = {}) {
  return { id, session: { id, header: { id, ...header } } }
}

test('only the owner session and its subagent descendants are authorized', () => {
  const agents = new Map([
    ['s1', agent('s1')],
    ['s2', agent('s2', { origin: 'subagent', parentSession: 's1' })],
    ['s3', agent('s3', { origin: 'subagent', parentSession: 's2' })],
    ['s4', agent('s4')],
    ['fork', agent('fork', { origin: 'rewind', parentSession: 's1' })],
  ])
  const getAgent = id => agents.get(id)
  assert.equal(isOwnerOrDescendant('s1', 's1', getAgent), true)
  assert.equal(isOwnerOrDescendant('s1', 's2', getAgent), true)
  assert.equal(isOwnerOrDescendant('s1', 's3', getAgent), true)
  assert.equal(isOwnerOrDescendant('s1', 's4', getAgent), false)
  assert.equal(isOwnerOrDescendant('s1', 'fork', getAgent), false)

  const access = createEditorAccess({
    getOwner: () => ({ sessionId: 's1', workspace: '/work' }),
    getAgents: () => ({ get: getAgent }),
  })
  assert.equal(access.authorize({ agent: agents.get('s1') }).workspace, '/work')
  assert.equal(access.authorize({ agent: agents.get('s3') }).sessionId, 's1')
  assert.throws(() => access.authorize({ agent: agents.get('s4') }), /another DSH session/)
  assert.throws(() => access.authorize({ agent: agents.get('fork') }), /another DSH session/)
  assert.throws(() => access.authorize({}), /agent session/)
})

test('workspace paths reject absolute, parent and symlink escapes', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-access-'))
  const outside = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-outside-'))
  try {
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1\n')
    writeFileSync(path.join(outside, 'secret.ts'), 'secret\n')
    const inside = resolveWorkspacePath(root, 'src/a.ts')
    assert.equal(isWithinWorkspace(root, inside), true)
    assert.equal(isWithinWorkspace(root, path.join(outside, 'secret.ts')), false)
    assert.throws(() => resolveWorkspacePath(root, '../outside/secret.ts'), /outside the Code Server workspace/)
    assert.throws(() => resolveWorkspacePath(root, path.join(outside, 'secret.ts')), /outside the Code Server workspace/)
    const link = path.join(root, 'link.ts')
    try {
      symlinkSync(path.join(outside, 'secret.ts'), link, 'file')
    } catch (error) {
      t.skip(`symlink unavailable: ${error.code}`)
      return
    }
    assert.equal(isWithinWorkspace(root, link), false)
    assert.throws(() => resolveWorkspacePath(root, 'link.ts'), /outside the Code Server workspace/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
