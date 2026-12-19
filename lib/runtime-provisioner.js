import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { missingDefaultExtensions } from './default-extensions.js'
import { ensureCodeServer } from './download.js'
import { ensureLanguagePackRegistered } from './language-pack.js'
import { patchNodePtyFromVSCode } from './node-pty-patch.js'
import { nodeExecutable } from './platform.js'
import { runCommand } from './process.js'
import { createVsixFromDirectory } from './vsix.js'
import {
  ensureAIFeaturesDisabled,
  ensureSecondarySideBarHidden,
  ensureWorkspaceTrustDisabled,
} from './workspace-trust.js'

export const BRIDGE_EXTENSION_ID = 'local.dsh-code-bridge'

export function runtimePaths(installDir) {
  const dataDir = path.join(installDir, 'data')
  return {
    installDir,
    dataDir,
    userDataDir: path.join(dataDir, 'user-data'),
    extensionsDir: path.join(dataDir, 'extensions'),
    tmpDir: path.join(dataDir, 'tmp'),
  }
}

/**
 * Installs and prepares the code-server runtime for one workspace.
 *
 * Every step is idempotent and reports what it changed through `log`; the
 * manager owns lifecycle/state only. The dependencies are injectable so the
 * pipeline can be tested without downloading or spawning code-server.
 */
export function createRuntimeProvisioner({
  version,
  installDir,
  extensionDir,
  platform = process.platform,
  arch = process.arch,
  ensureRuntime = ensureCodeServer,
  run = runCommand,
  createVsix = createVsixFromDirectory,
}) {
  const paths = runtimePaths(installDir)
  const { dataDir, userDataDir, extensionsDir } = paths

  async function ensureExtensionInstalled(root, workspace, log, signal) {
    signal?.throwIfAborted()
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(extensionsDir, { recursive: true })
    const extensionPackage = JSON.parse(readFileSync(path.join(extensionDir, 'package.json'), 'utf8'))
    const marker = path.join(extensionsDir, '.dsh-code-bridge.version')
    const expected = `${extensionPackage.version}:${version}`
    const installed = readdirSync(extensionsDir).some(name => name.startsWith(`${BRIDGE_EXTENSION_ID}-`))
    let markerValue
    try { markerValue = readFileSync(marker, 'utf8').trim() } catch { /* missing */ }
    if (installed && markerValue === expected) return

    mkdirSync(path.join(dataDir, 'tmp'), { recursive: true })
    const vsix = path.join(dataDir, 'tmp', 'dsh-code-bridge.vsix')
    createVsix(extensionDir, vsix)
    const args = [
      '--install-extension', vsix,
      '--force',
      '--user-data-dir', userDataDir,
      '--extensions-dir', extensionsDir,
      '--disable-telemetry',
      '--disable-update-check',
    ]
    log(`installing VSIX ${extensionPackage.version}`)
    await run(nodeExecutable(root, platform), [root, ...args], { cwd: workspace, signal })
    signal?.throwIfAborted()
    writeFileSync(marker, expected, { mode: 0o600 })
    rmSync(vsix, { force: true })
  }

  async function ensureDefaultExtensions(root, workspace, log, signal) {
    for (const extension of missingDefaultExtensions(readdirSync(extensionsDir))) {
      signal?.throwIfAborted()
      log(`installing default extension ${extension.id}`)
      try {
        await run(nodeExecutable(root, platform), [
          root,
          '--install-extension', extension.id,
          '--force',
          '--user-data-dir', userDataDir,
          '--extensions-dir', extensionsDir,
          '--disable-telemetry',
          '--disable-update-check',
        ], { cwd: workspace, signal })
        log(`installed default extension ${extension.id}`)
      } catch (error) {
        if (signal?.aborted) throw error
        log(`failed to install default extension ${extension.id}: ${error.message}`)
      }
    }
  }

  async function provision({ workspace, log = () => {}, onProgress = () => {}, signal }) {
    signal?.throwIfAborted()
    onProgress('checking code-server installation')
    const installed = await ensureRuntime({
      version,
      installDir,
      platform,
      arch,
      log,
      signal,
      onProgress: (bytes, total) => {
        onProgress(total > 0
          ? `downloading code-server ${Math.floor(bytes * 100 / total)}%`
          : `downloading code-server (${Math.floor(bytes / 1024 / 1024)} MiB)`)
      },
    })
    signal?.throwIfAborted()
    onProgress('preparing code-server')
    try {
      if (platform !== 'win32') chmodSync(nodeExecutable(installed.root, platform), 0o755)
    } catch { /* tar normally preserves executable bits */ }
    if (patchNodePtyFromVSCode(installed.root, { platform })) {
      log('using Microsoft-signed node-pty binaries from local VS Code')
    }
    await ensureExtensionInstalled(installed.root, workspace, log, signal)
    await ensureDefaultExtensions(installed.root, workspace, log, signal)
    signal?.throwIfAborted()
    if (ensureLanguagePackRegistered(userDataDir, extensionsDir)) log('registered Chinese language pack')
    if (ensureWorkspaceTrustDisabled(userDataDir)) log('workspace trust disabled in code-server user settings')
    if (ensureAIFeaturesDisabled(userDataDir)) log('code-server built-in AI features disabled in user settings')
    if (ensureSecondarySideBarHidden(userDataDir)) log('secondary sidebar hidden by default in code-server user settings')
    return {
      root: installed.root,
      node: nodeExecutable(installed.root, platform),
      userDataDir,
      extensionsDir,
      version,
    }
  }

  return { paths, provision }
}
