import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ensureWorkspaceTrustDisabled } from '../lib/workspace-trust.js'

test('writes workspace trust off and preserves existing settings', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-trust-'))
  const user = path.join(dir, 'User')
  mkdirSync(user, { recursive: true })
  const file = path.join(user, 'settings.json')
  writeFileSync(file, '{\n  // keep this setting\n  "editor.fontSize": 14,\n}\n')
  try {
    assert.equal(ensureWorkspaceTrustDisabled(dir), true)
    const settings = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(settings['security.workspace.trust.enabled'], false)
    assert.equal(settings['editor.fontSize'], 14)
    assert.equal(ensureWorkspaceTrustDisabled(dir), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
