import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { findSignedVSCodeNodePty, patchNodePtyFromVSCode } from '../lib/node-pty-patch.js'

function writePty(base, version, content) {
  const dir = path.join(base, 'resources', 'app', 'node_modules.asar.unpacked', 'node-pty')
  mkdirSync(path.join(dir, 'build', 'Release'), { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'node-pty', version }))
  writeFileSync(path.join(dir, 'build', 'Release', 'conpty.node'), content)
  writeFileSync(path.join(dir, 'build', 'Release', 'conpty_console_list.node'), content)
  return dir
}

test('reuses matching signed node-pty binaries from a local VS Code installation', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-pty-'))
  const root = path.join(dir, 'code-server')
  const target = path.join(root, 'lib', 'vscode', 'node_modules', 'node-pty')
  mkdirSync(path.join(target, 'build', 'Release'), { recursive: true })
  writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: 'node-pty', version: '1.2.0-beta.19' }))
  writeFileSync(path.join(target, 'build', 'Release', 'conpty.node'), 'unsigned')
  writeFileSync(path.join(target, 'build', 'Release', 'conpty_console_list.node'), 'unsigned')
  const vscode = path.join(dir, 'vscode')
  writePty(path.join(vscode, 'old-version'), '1.2.0-beta.15', 'wrong')
  const signed = writePty(path.join(vscode, 'current-version'), '1.2.0-beta.19', 'microsoft-signed')
  try {
    assert.equal(findSignedVSCodeNodePty(root, [vscode])?.directory, signed)
    assert.equal(patchNodePtyFromVSCode(root, { platform: 'win32', bases: [vscode] }), true)
    assert.equal(readFileSync(path.join(target, 'build', 'Release', 'conpty.node'), 'utf8'), 'microsoft-signed')
    assert.equal(patchNodePtyFromVSCode(root, { platform: 'win32', bases: [vscode] }), false)
    assert.equal(patchNodePtyFromVSCode(root, { platform: 'linux', bases: [vscode] }), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
