import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { archiveName, assetFor, normalizeVersion, versionRoot } from './platform.js'

export function releaseApiUrl(version) {
  return `https://api.github.com/repos/coder/code-server/releases/tags/v${normalizeVersion(version)}`
}

export function findReleaseAsset(release, name) {
  const asset = release?.assets?.find(item => item?.name === name)
  if (asset === undefined) throw new Error(`code-server release has no asset ${name}`)
  return asset
}

export function digestMatches(expected, actual) {
  return typeof expected === 'string' && expected.replace(/^sha256:/i, '').toLowerCase() === String(actual).toLowerCase()
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

/**
 * Download sources, in order. The USTC mirror is a university-maintained
 * GitHub release mirror; ghproxy is a fallback for versions it has not synced
 * yet. Every source is checked against the official release digest.
 */
export function defaultSources(version, name) {
  const normalized = normalizeVersion(version)
  const github = `https://github.com/coder/code-server/releases/download/v${normalized}/${name}`
  const ustcDir = `https://mirrors.ustc.edu.cn/github-release/coder/code-server/v${normalized}/`
  return [
    {
      id: 'ustc',
      url: `${ustcDir}${name}`,
      headers: { 'user-agent': BROWSER_UA, referer: ustcDir },
    },
    {
      id: 'ghproxy-imciel',
      url: `https://ghproxy.imciel.com/${github}`,
      headers: { 'user-agent': BROWSER_UA },
    },
    {
      id: 'gh-proxy-org',
      url: `https://gh-proxy.org/${github}`,
      headers: { 'user-agent': BROWSER_UA },
    },
    {
      id: 'github',
      url: github,
      headers: { 'user-agent': BROWSER_UA },
    },
  ]
}

export function isInstalled(root, platform = process.platform) {
  return existsSync(path.join(root, 'lib', 'vscode', 'product.json'))
    && existsSync(path.join(root, 'lib', platform === 'win32' ? 'node.exe' : 'node'))
    && existsSync(path.join(root, 'bin', platform === 'win32' ? 'code-server.cmd' : 'code-server'))
}

/**
 * code-server 4.150.0's VS Code tree loads @vscode/windows-registry while
 * computing a telemetry machine ID. Its native binary is unsigned and some
 * Windows Application Control policies reject it, taking down the workbench.
 * The registry calls are optional; make only that native load best-effort.
 */
export function patchWindowsRegistryFallback(root, platform = process.platform) {
  if (platform !== 'win32') return false
  const file = path.join(root, 'lib', 'vscode', 'node_modules', '@vscode', 'windows-registry', 'dist', 'index.js')
  let source
  try { source = readFileSync(file, 'utf8') } catch { return false }
  if (source.includes('DSH_WINDOWS_REGISTRY_FALLBACK')) return false
  const original = "const windowRegistry = process.platform === 'win32' ? require('../build/Release/winregistry.node') : null;"
  if (!source.includes(original)) return false
  const replacement = [
    'let windowRegistry = null; // DSH_WINDOWS_REGISTRY_FALLBACK',
    "if (process.platform === 'win32') {",
    "    try { windowRegistry = require('../build/Release/winregistry.node'); }",
    '    catch { windowRegistry = null; }',
    '}',
  ].join('\n')
  writeFileSync(file, source.replace(original, replacement))
  return true
}

async function openDownload(url, headers, fetchImpl, signal) {
  let response = await fetchImpl(url, { redirect: 'follow', headers, signal })
  const type = String(response.headers.get('content-type') ?? '').toLowerCase()
  if (type.includes('text/html')) {
    const text = await response.text()
    const match = text.match(/document\.cookie\s*=\s*"addr=([^;"]+)/)
    if (match === null) throw new Error(`Download source returned HTML (HTTP ${response.status})`)
    // USTC asks browsers to set this short-lived cookie with JavaScript.
    response = await fetchImpl(url, {
      redirect: 'follow',
      headers: { ...headers, cookie: `addr=${match[1]}` },
      signal,
    })
  }
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`)
  return response
}

export async function downloadFile(url, dest, { fetchImpl = globalThis.fetch, onProgress, headers = {}, signal } = {}) {
  signal?.throwIfAborted()
  rmSync(dest, { force: true })
  const response = await openDownload(url, headers, fetchImpl, signal)
  if (response.body === null) throw new Error('Download response has no body')
  const hash = createHash('sha256')
  let bytes = 0
  const total = Number(response.headers.get('content-length') ?? 0)
  const source = Readable.fromWeb(response.body)
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk)
      bytes += chunk.length
      onProgress?.(bytes, total)
      callback(null, chunk)
    },
  })
  await pipeline(source, meter, createWriteStream(dest, { mode: 0o600 }))
  return { sha256: hash.digest('hex'), bytes }
}

export function extractTarGz(archive, dest, { signal } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archive, '-C', dest], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.once('error', reject)
    child.once('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(`tar failed with exit code ${code}: ${stderr.trim()}`))
    })
  })
}

function extractedRoot(dir, platform = process.platform) {
  const expected = platform === 'win32' ? 'code-server.cmd' : 'code-server'
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory()) continue
    const candidate = path.join(dir, item.name)
    if (existsSync(path.join(candidate, 'bin', expected))) return candidate
  }
  if (existsSync(path.join(dir, 'bin', expected))) return dir
  throw new Error(`Extracted archive does not contain bin/${expected}`)
}

export async function ensureCodeServer({
  version,
  installDir,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  extract = extractTarGz,
  sources,
  log = () => {},
  onProgress,
  signal,
}) {
  signal?.throwIfAborted()
  const normalized = normalizeVersion(version)
  const asset = assetFor(platform, arch)
  const root = versionRoot(installDir, normalized, platform, arch)
  if (isInstalled(root, platform)) {
    if (patchWindowsRegistryFallback(root, platform)) log('patched optional Windows registry module fallback')
    return { root, version: normalized, asset, installed: false }
  }

  log(`installing code-server ${normalized} (${asset})`)
  const response = await fetchImpl(releaseApiUrl(normalized), {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'dsh-code-server',
    },
    signal,
  })
  if (!response.ok) throw new Error(`Cannot read code-server release metadata: HTTP ${response.status}`)
  const release = await response.json()
  const name = archiveName(normalized, platform, arch)
  const releaseAsset = findReleaseAsset(release, name)
  const expected = releaseAsset.digest?.replace(/^sha256:/i, '')
  if (!expected) throw new Error(`code-server asset ${name} has no sha256 digest`)

  mkdirSync(path.join(installDir, 'tmp'), { recursive: true, mode: 0o700 })
  const temp = path.join(installDir, 'tmp', `${normalized}-${asset}-${process.pid}-${Date.now()}`)
  mkdirSync(temp, { recursive: true, mode: 0o700 })
  const archive = path.join(temp, name)
  try {
    let downloaded
    let lastError
    for (const source of sources ?? defaultSources(normalized, name)) {
      signal?.throwIfAborted()
      try {
        log(`downloading from ${source.id ?? source.url}`)
        const result = await downloadFile(source.url, archive, { fetchImpl, onProgress, headers: source.headers, signal })
        if (!digestMatches(expected, result.sha256)) {
          throw new Error(`checksum mismatch: expected ${expected}, got ${result.sha256}`)
        }
        downloaded = result
        break
      } catch (error) {
        if (signal?.aborted) throw error
        lastError = error
        log(`source failed (${source.id ?? source.url}): ${error.message}`)
      }
    }
    if (downloaded === undefined) throw lastError ?? new Error('No code-server download source succeeded')
    signal?.throwIfAborted()
    await extract(archive, temp, { signal })
    signal?.throwIfAborted()
    const source = extractedRoot(temp, platform)
    mkdirSync(path.dirname(root), { recursive: true })
    rmSync(root, { recursive: true, force: true })
    renameSync(source, root)
    if (!isInstalled(root, platform)) throw new Error(`Installed code-server is incomplete at ${root}`)
    if (patchWindowsRegistryFallback(root, platform)) log('patched optional Windows registry module fallback')
    log(`installed code-server ${normalized} at ${root}`)
    return { root, version: normalized, asset, installed: true }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
