const path = require('node:path')
const { execFile } = require('node:child_process')
const { existsSync } = require('node:fs')
const { promisify } = require('node:util')

const protocol = require('./shared/protocol.cjs')

const { LIMITS, MESSAGE_TYPES } = protocol
const MAX_DIFF_CHARS = LIMITS.maxDiffCharsExtension
const MAX_FILES = LIMITS.maxFiles
const MAX_REQUIREMENTS_CHARS = LIMITS.maxRequirementsChars
const MAX_RECENT_COMMITS = LIMITS.maxRecentCommits
const execFileAsync = promisify(execFile)

function toPosix(value) {
  return String(value).replace(/\\/g, '/')
}

function relativePath(root, file) {
  const relative = path.relative(root, file)
  return toPosix(relative === '' ? path.basename(file) : relative)
}

function truncateDiff(diff, limit = MAX_DIFF_CHARS) {
  const text = String(diff ?? '')
  if (text.length <= limit) return { text, truncated: false }
  return { text: text.slice(0, limit), truncated: true }
}

function branchLabel(head) {
  if (head === null || typeof head !== 'object') return ''
  if (typeof head.name === 'string' && head.name !== '') return head.name
  if (typeof head.commit === 'string' && head.commit !== '') return `detached@${head.commit.slice(0, 7)}`
  return ''
}

function changePath(change) {
  const uri = change?.uri
  return typeof uri?.fsPath === 'string' ? uri.fsPath : ''
}

function changeList(value) {
  return Array.isArray(value) ? value : []
}

async function readRecentCommits(root) {
  if (root === '' || !existsSync(root)) return []
  try {
    const { stdout } = await execFileAsync('git', [
      '-C', root,
      'log', `-${MAX_RECENT_COMMITS}`,
      '--format=%s',
    ], { timeout: 3000, maxBuffer: 64 * 1024, windowsHide: true })
    return String(stdout)
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .slice(0, MAX_RECENT_COMMITS)
      .map(line => line.slice(0, LIMITS.maxRecentCommitChars))
  } catch {
    return []
  }
}

/**
 * Build the bridge request from the built-in Git extension's repository API.
 * Staged changes describe what a normal commit will contain; when nothing is
 * staged, fall back to unstaged tracked changes plus untracked file names.
 */
async function buildCommitMessageRequest(repo, userRequirements = '', locale = '') {
  if (repo === undefined || repo === null) throw new Error('No Git repository is available')
  const state = repo.state ?? {}
  const indexChanges = changeList(state.indexChanges)
  const workingTreeChanges = changeList(state.workingTreeChanges)
  const untrackedChanges = changeList(state.untrackedChanges)
  if (indexChanges.length === 0 && workingTreeChanges.length === 0 && untrackedChanges.length === 0) return undefined

  const staged = indexChanges.length > 0
  const root = repo.rootUri?.fsPath ?? ''
  const files = []
  const add = (changes, label) => {
    for (const change of changes) {
      const file = changePath(change)
      if (file === '') continue
      const relative = root === '' ? path.basename(file) : relativePath(root, file)
      files.push(`${relative} (${label})`)
    }
  }
  if (staged) {
    add(indexChanges, 'staged')
  } else {
    add(workingTreeChanges, 'unstaged')
    add(untrackedChanges, 'untracked')
  }

  const diff = typeof repo.diff === 'function' ? await repo.diff(staged) : ''
  const truncated = truncateDiff(diff)
  const requirements = typeof userRequirements === 'string'
    ? userRequirements.trim().slice(0, MAX_REQUIREMENTS_CHARS)
    : ''
  const normalizedLocale = typeof locale === 'string' ? locale.trim().slice(0, LIMITS.maxLocaleChars) : ''
  return {
    type: MESSAGE_TYPES.generateCommitMessage,
    repo: {
      name: root === '' ? '' : path.basename(root),
      branch: branchLabel(state.HEAD),
    },
    staged,
    files: files.slice(0, MAX_FILES),
    diff: truncated.text,
    diffTruncated: truncated.truncated,
    userRequirements: requirements,
    locale: normalizedLocale,
    recentCommits: await readRecentCommits(root),
  }
}

module.exports = {
  MAX_DIFF_CHARS,
  MAX_FILES,
  MAX_REQUIREMENTS_CHARS,
  MAX_RECENT_COMMITS,
  buildCommitMessageRequest,
  truncateDiff,
  branchLabel,
}
