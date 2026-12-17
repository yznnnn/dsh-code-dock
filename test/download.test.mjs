import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  defaultSources,
  digestMatches,
  downloadFile,
  ensureCodeServer,
  findReleaseAsset,
  isInstalled,
  patchWindowsRegistryFallback,
} from '../lib/download.js'

test('release metadata helpers reject missing assets and compare sha256 digests', () => {
  const release = { assets: [{ name: 'code-server-4.151.0-linux-amd64.tar.gz', digest: 'sha256:ABC' }] }
  assert.equal(findReleaseAsset(release, 'code-server-4.151.0-linux-amd64.tar.gz').digest, 'sha256:ABC')
  assert.throws(() => findReleaseAsset(release, 'missing.tar.gz'), /no asset/)
  assert.equal(digestMatches('sha256:abc', 'ABC'), true)
  assert.equal(digestMatches('sha256:abc', 'def'), false)
})

test('downloads, verifies, extracts and atomically installs code-server', async () => {
  const installDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-download-'))
  const bytes = Buffer.from('fake-archive-bytes')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const assetName = 'code-server-4.151.0-windows-amd64.tar.gz'
  let apiCalls = 0
  const fetchImpl = async (url) => {
    if (String(url).includes('/releases/tags/')) {
      apiCalls++
      return new Response(JSON.stringify({
        assets: [{ name: assetName, digest: `sha256:${digest}`, browser_download_url: 'https://example.invalid/archive' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } })
  }
  const extract = async (archive, dest) => {
    assert.equal(readFileSync(archive).toString(), bytes.toString())
    const root = path.join(dest, 'code-server-4.151.0-windows-amd64')
    mkdirSync(path.join(root, 'bin'), { recursive: true })
    mkdirSync(path.join(root, 'lib', 'vscode'), { recursive: true })
    writeFileSync(path.join(root, 'bin', 'code-server.cmd'), '@echo off\r\n')
    writeFileSync(path.join(root, 'lib', 'node.exe'), 'fake node')
    writeFileSync(path.join(root, 'lib', 'vscode', 'product.json'), '{"quality":"stable","commit":"abc"}')
  }
  try {
    const result = await ensureCodeServer({
      version: '4.151.0',
      installDir,
      platform: 'win32',
      arch: 'x64',
      fetchImpl,
      extract,
    })
    assert.equal(result.installed, true)
    assert.equal(apiCalls, 1)
    assert.equal(isInstalled(result.root, 'win32'), true)
    assert.equal(readFileSync(path.join(result.root, 'lib', 'vscode', 'product.json'), 'utf8').includes('stable'), true)
    const again = await ensureCodeServer({
      version: '4.151.0',
      installDir,
      platform: 'win32',
      arch: 'x64',
      fetchImpl,
      extract,
    })
    assert.equal(again.installed, false)
    assert.equal(apiCalls, 1)
  } finally {
    rmSync(installDir, { recursive: true, force: true })
  }
})

test('uses the USTC mirror first and handles its JavaScript verification cookie', async () => {
  const name = 'code-server-4.150.0-windows-amd64.tar.gz'
  const sources = defaultSources('4.150.0', name)
  assert.match(sources[0].url, /^https:\/\/mirrors\.ustc\.edu\.cn\/github-release\/coder\/code-server\/v4\.150\.0\//)
  assert.match(sources[0].headers.referer, /\/v4\.150\.0\/$/)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-ustc-'))
  const dest = path.join(dir, 'archive.tgz')
  let calls = 0
  const fetchImpl = async (_url, init) => {
    calls++
    if (calls === 1) {
      return new Response('<html>Verifying your browser<script>document.cookie = "addr=203.0.113.7; max-age=300";</script></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    }
    assert.equal(init.headers.cookie, 'addr=203.0.113.7')
    return new Response(Buffer.from('payload'), { status: 200, headers: { 'content-length': '7' } })
  }
  try {
    const result = await downloadFile(sources[0].url, dest, { fetchImpl, headers: sources[0].headers })
    assert.equal(result.bytes, 7)
    assert.equal(readFileSync(dest, 'utf8'), 'payload')
    assert.equal(calls, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('makes the optional Windows registry native load best-effort and idempotent', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-winreg-'))
  const file = path.join(dir, 'lib', 'vscode', 'node_modules', '@vscode', 'windows-registry', 'dist', 'index.js')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, "const windowRegistry = process.platform === 'win32' ? require('../build/Release/winregistry.node') : null;\nmodule.exports = { GetStringRegKey: () => '' };\n")
  try {
    assert.equal(patchWindowsRegistryFallback(dir, 'win32'), true)
    const patched = readFileSync(file, 'utf8')
    assert.match(patched, /DSH_WINDOWS_REGISTRY_FALLBACK/)
    assert.match(patched, /try \{ windowRegistry = require/)
    assert.equal(patchWindowsRegistryFallback(dir, 'win32'), false)
    assert.equal(patchWindowsRegistryFallback(dir, 'linux'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
