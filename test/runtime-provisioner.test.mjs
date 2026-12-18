import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRuntimeProvisioner, runtimePaths } from '../lib/runtime-provisioner.js'

test('runtimePaths keeps the data layout in one place', () => {
  const paths = runtimePaths('/install')
  assert.equal(paths.dataDir, path.join('/install', 'data'))
  assert.equal(paths.userDataDir, path.join('/install', 'data', 'user-data'))
  assert.equal(paths.extensionsDir, path.join('/install', 'data', 'extensions'))
  assert.equal(paths.tmpDir, path.join('/install', 'data', 'tmp'))
})

test('provisions a runtime: installs the bridge VSIX once, defaults and settings', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-provision-'))
  const installDir = path.join(dir, 'install')
  const root = path.join(installDir, 'versions', '4.151.0-linux-amd64')
  mkdirSync(root, { recursive: true })
  const extensionDir = path.resolve('extension')
  const extensionVersion = JSON.parse(readFileSync(path.join(extensionDir, 'package.json'), 'utf8')).version
  const calls = []
  const logs = []
  const progress = []
  let vsixContainsShared = false
  const provisioner = createRuntimeProvisioner({
    version: '4.151.0',
    installDir,
    extensionDir,
    platform: 'linux',
    arch: 'x64',
    ensureRuntime: async options => {
      assert.equal(options.version, '4.151.0')
      assert.equal(options.installDir, installDir)
      assert.equal(options.platform, 'linux')
      assert.equal(options.arch, 'x64')
      return { root }
    },
    run: async (command, args, options) => {
      calls.push({ command, args, options })
      const extensionsDir = path.join(installDir, 'data', 'extensions')
      mkdirSync(extensionsDir, { recursive: true })
      const extensionsJson = path.join(extensionsDir, 'extensions.json')
      if (!existsSync(extensionsJson)) writeFileSync(extensionsJson, '[]\n')
      const index = args.indexOf('--install-extension')
      if (index !== -1 && String(args[index + 1]).endsWith('dsh-code-bridge.vsix')) {
        vsixContainsShared = readFileSync(args[index + 1]).includes(Buffer.from('extension/shared/protocol.cjs'))
        mkdirSync(path.join(extensionsDir, `local.dsh-code-bridge-${extensionVersion}`), { recursive: true })
      }
      return { stdout: '', stderr: '' }
    },
  })
  try {
    const runtime = await provisioner.provision({
      workspace: dir,
      log: message => logs.push(message),
      onProgress: message => progress.push(message),
    })
    assert.equal(runtime.root, root)
    assert.equal(runtime.node, path.join(root, 'lib', 'node'))
    assert.equal(runtime.userDataDir, path.join(installDir, 'data', 'user-data'))
    assert.equal(progress[0], 'checking code-server installation')
    assert.ok(progress.includes('preparing code-server'))
    assert.equal(vsixContainsShared, true)
    const marker = path.join(runtime.extensionsDir, '.dsh-code-bridge.version')
    assert.equal(readFileSync(marker, 'utf8').trim(), `${extensionVersion}:4.151.0`)
    const defaultCalls = calls.filter(call => call.args.includes('--install-extension') && call.args.some(arg => /vscode-language-pack-zh-hans|git-graph/.test(arg)))
    assert.equal(defaultCalls.length, 2)
    const settings = JSON.parse(readFileSync(path.join(runtime.userDataDir, 'User', 'settings.json'), 'utf8'))
    assert.equal(settings['security.workspace.trust.enabled'], false)
    assert.equal(settings['chat.disableAIFeatures'], true)
    assert.equal(settings['workbench.secondarySideBar.defaultVisibility'], 'hidden')

    calls.length = 0
    await provisioner.provision({ workspace: dir, log: () => {}, onProgress: () => {} })
    assert.ok(!calls.some(call => call.args.some(arg => String(arg).endsWith('dsh-code-bridge.vsix'))))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
