import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ASSETS = {
  win32: { x64: 'windows-amd64' },
  darwin: { x64: 'macos-amd64', arm64: 'macos-arm64' },
  linux: { x64: 'linux-amd64', arm64: 'linux-arm64' },
}

export function normalizeVersion(value) {
  const version = String(value ?? '').trim().replace(/^v/i, '')
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Unsupported code-server version: ${JSON.stringify(value)}`)
  }
  return version
}

export function expandHome(value) {
  if (value === '~') return os.homedir()
  if (String(value).startsWith('~/') || String(value).startsWith('~\\')) {
    return path.join(os.homedir(), String(value).slice(2))
  }
  return String(value)
}

export function assetFor(platform = process.platform, arch = process.arch) {
  const asset = ASSETS[platform]?.[arch]
  if (asset === undefined) {
    throw new Error(`Unsupported platform for code-server: ${platform}/${arch}`)
  }
  return asset
}

export function archiveName(version, platform = process.platform, arch = process.arch) {
  return `code-server-${normalizeVersion(version)}-${assetFor(platform, arch)}.tar.gz`
}

export function versionRoot(installDir, version, platform = process.platform, arch = process.arch) {
  return path.join(installDir, 'versions', `${normalizeVersion(version)}-${assetFor(platform, arch)}`)
}

export function nodeExecutable(root, platform = process.platform) {
  return path.join(root, 'lib', platform === 'win32' ? 'node.exe' : 'node')
}

/**
 * code-server's web workbench treats a folder query without a leading slash
 * as a URI, so `C:\foo` becomes a `c:` scheme. A leading slash is required
 * for Windows drive paths (`/C:/foo`).
 */
export function folderParameter(workspace) {
  const normalized = String(workspace).replace(/\\/g, '/')
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

export function productPathFromRoot(root) {
  const productFile = path.join(root, 'lib', 'vscode', 'product.json')
  let product
  try {
    product = JSON.parse(readFileSync(productFile, 'utf8'))
  } catch (error) {
    throw new Error(`Cannot read code-server product.json at ${productFile}: ${error.message}`)
  }
  if (typeof product.commit !== 'string' || product.commit === '') {
    throw new Error(`code-server product.json has no commit at ${productFile}`)
  }
  return `${product.quality ?? 'stable'}-${product.commit}`
}

export const SUPPORTED_PLATFORMS = Object.freeze({
  win32: ['x64'],
  darwin: ['x64', 'arm64'],
  linux: ['x64', 'arm64'],
})
