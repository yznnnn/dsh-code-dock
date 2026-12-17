import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  archiveName,
  assetFor,
  folderParameter,
  normalizeVersion,
  productPathFromRoot,
  versionRoot,
} from '../lib/platform.js'

test('maps the five official code-server targets', () => {
  assert.equal(assetFor('win32', 'x64'), 'windows-amd64')
  assert.equal(assetFor('darwin', 'x64'), 'macos-amd64')
  assert.equal(assetFor('darwin', 'arm64'), 'macos-arm64')
  assert.equal(assetFor('linux', 'x64'), 'linux-amd64')
  assert.equal(assetFor('linux', 'arm64'), 'linux-arm64')
  assert.throws(() => assetFor('win32', 'arm64'), /Unsupported platform/)
  assert.throws(() => assetFor('linux', 'ia32'), /Unsupported platform/)
})

test('normalizes versions and names archives', () => {
  assert.equal(normalizeVersion('v4.151.0'), '4.151.0')
  assert.equal(archiveName('4.151.0', 'win32', 'x64'), 'code-server-4.151.0-windows-amd64.tar.gz')
  assert.throws(() => normalizeVersion('latest'), /Unsupported code-server version/)
  assert.match(versionRoot('/tmp/cs', '4.151.0', 'linux', 'arm64'), /versions[\\/]4\.151\.0-linux-arm64$/)
})

test('prefixes Windows drive folders so code-server does not parse C: as a URI scheme', () => {
  assert.equal(folderParameter('C:\\Users\\yzn\\project\\dsh-code-server'), '/C:/Users/yzn/project/dsh-code-server')
  assert.equal(folderParameter('C:/Users/yzn/project/dsh-code-server'), '/C:/Users/yzn/project/dsh-code-server')
  assert.equal(folderParameter('/home/yzn/project'), '/home/yzn/project')
})

test('reads the workbench WebSocket product path from product.json', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-platform-'))
  try {
    mkdirSync(path.join(dir, 'lib', 'vscode'), { recursive: true })
    writeFileSync(path.join(dir, 'lib', 'vscode', 'product.json'), JSON.stringify({ quality: 'stable', commit: 'abc123' }))
    assert.equal(productPathFromRoot(dir), 'stable-abc123')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
