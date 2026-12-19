'use strict'

/**
 * Wire contract shared by the DSH Host plugin and the code-server VSIX.
 *
 * This file is dependency-free CommonJS on purpose: the Host (ESM) imports it
 * as a default import and the VSIX requires it. It lives inside `extension/`
 * so the VSIX builder (which walks that directory) packages the same file the
 * Host imports; there is exactly one source of truth.
 *
 * The browser client (client.js) still carries a few literal copies because it
 * is served as a pre-built loader factory without a bundling step. Those
 * copies are locked to this module by test/protocol.test.mjs; the client build
 * split (P1-3) will let client.js import the shared constants directly.
 */

const API_PREFIX = '/api/dsh-code-server'

const MESSAGE_TYPES = Object.freeze({
  selection: 'selection',
  generateCommitMessage: 'generateCommitMessage',
  followState: 'followState',
  setFollow: 'setFollow',
})

/**
 * Unified request model for both directions.
 *
 * Every request is an envelope `{ type, ...payload }` and every response is
 * `{ ok: true, result? }` or `{ ok: false, error }`. The kind says what a
 * successful response means:
 *
 * - `command` — the side effect ran (result is optional execution detail)
 * - `query`   — result is the requested data
 * - `notify`  — result is the acknowledgement `{ received: true }`
 *
 * Host → extension requests travel over the extension's control server
 * (`POST /request`); extension → Host requests travel over the gateway bridge.
 */
const REQUEST_TYPES = Object.freeze({
  open: { direction: 'host-to-extension', kind: 'command' },
  diff: { direction: 'host-to-extension', kind: 'command' },
  state: { direction: 'host-to-extension', kind: 'query' },
  definition: { direction: 'host-to-extension', kind: 'query' },
  references: { direction: 'host-to-extension', kind: 'query' },
  documentSymbol: { direction: 'host-to-extension', kind: 'query' },
  terminalRun: { direction: 'host-to-extension', kind: 'command' },
  terminalList: { direction: 'host-to-extension', kind: 'query' },
  terminalRead: { direction: 'host-to-extension', kind: 'query' },
  terminalStop: { direction: 'host-to-extension', kind: 'command' },
  format: { direction: 'host-to-extension', kind: 'command' },
  rename: { direction: 'host-to-extension', kind: 'command' },
  organizeImports: { direction: 'host-to-extension', kind: 'command' },
  selection: { direction: 'extension-to-host', kind: 'notify' },
  generateCommitMessage: { direction: 'extension-to-host', kind: 'query' },
  followState: { direction: 'extension-to-host', kind: 'query' },
  setFollow: { direction: 'extension-to-host', kind: 'command' },
})

/** Look up one request type's direction and kind; undefined for unknown types. */
function requestSpec(type) {
  return typeof type === 'string' && Object.hasOwn(REQUEST_TYPES, type) ? REQUEST_TYPES[type] : undefined
}

const ENV_NAMES = Object.freeze({
  eventUrl: 'DSH_CODE_SERVER_EVENT_URL',
  controlPort: 'DSH_CODE_SERVER_CONTROL_PORT',
  controlToken: 'DSH_CODE_SERVER_CONTROL_TOKEN',
})

const LIMITS = Object.freeze({
  // Bridge request caps enforced by the Host (the VSIX applies the same caps
  // before sending so the payload stays small).
  maxFiles: 200,
  maxFileChars: 500,
  maxRequirementsChars: 1000,
  maxRecentCommits: 8,
  maxRecentCommitChars: 200,
  maxLocaleChars: 32,
  maxRepoFieldChars: 200,
  // The Host prompt budget is the trust boundary.
  maxDiffChars: 120_000,
  // The VSIX truncates before sending.
  maxDiffCharsExtension: 60_000,
  maxOutputTokens: 512,
  maxMessageChars: 4000,
})

const DRAG_TYPES = Object.freeze([
  'codefiles',
  'codeeditors',
  'resourceurls',
  'application/vnd.code.uri-list',
])

const DRAG_MESSAGE_MARK = 'dsh-code-server-drag'

const DRAG_MESSAGE_FIELD = 'dshCodeServerDrag'

const DRAG_PAYLOAD_FIELDS = Object.freeze({
  codeFiles: 'codeFiles',
  codeEditors: 'codeEditors',
  resourceUrls: 'resourceUrls',
  uriList: 'uriList',
})

function protocolError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

/**
 * Keep only the fields the DSH draft needs. Raw selection text and editor
 * metadata never leave the Host.
 */
function normalizeSelection(payload) {
  if (payload === null || typeof payload !== 'object' || payload.type !== MESSAGE_TYPES.selection) {
    throw protocolError(400, 'Unsupported bridge event')
  }
  const absolutePath = String(payload.absolutePath ?? '')
  if (absolutePath === '') throw protocolError(400, 'Selection has no file path')
  const startLine = Number(payload.startLine)
  const endLine = Number(payload.endLine)
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw protocolError(400, 'Selection has an invalid line range')
  }
  return {
    type: MESSAGE_TYPES.selection,
    absolutePath,
    startLine,
    endLine,
  }
}

function normalizeFollowStateRequest(payload) {
  if (payload === null || typeof payload !== 'object' || payload.type !== MESSAGE_TYPES.followState) {
    throw protocolError(400, 'Unsupported follow state request')
  }
  return { type: MESSAGE_TYPES.followState }
}

function normalizeSetFollowRequest(payload) {
  if (payload === null || typeof payload !== 'object' || payload.type !== MESSAGE_TYPES.setFollow || typeof payload.enabled !== 'boolean') {
    throw protocolError(400, 'setFollow requires a boolean enabled value')
  }
  return { type: MESSAGE_TYPES.setFollow, enabled: payload.enabled }
}

/**
 * Validate and detach one bridge request. The extension already truncates
 * diffs, but the Host remains the trust boundary for its own prompt budget.
 */
function normalizeCommitMessageRequest(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload.type !== MESSAGE_TYPES.generateCommitMessage) {
    throw protocolError(400, 'Unsupported commit message request')
  }
  const repo = payload.repo !== null && typeof payload.repo === 'object' && !Array.isArray(payload.repo) ? payload.repo : {}
  const files = Array.isArray(payload.files)
    ? payload.files
      .filter(item => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim().slice(0, LIMITS.maxFileChars))
      .slice(0, LIMITS.maxFiles)
    : []
  const rawDiff = typeof payload.diff === 'string' ? payload.diff : ''
  const diff = rawDiff.slice(0, LIMITS.maxDiffChars)
  const diffTruncated = payload.diffTruncated === true || rawDiff.length > LIMITS.maxDiffChars
  if (diff.trim() === '' && files.length === 0) {
    throw protocolError(400, 'The request contains no Git changes')
  }
  const name = typeof repo.name === 'string' ? repo.name.trim().slice(0, LIMITS.maxRepoFieldChars) : ''
  const branch = typeof repo.branch === 'string' ? repo.branch.trim().slice(0, LIMITS.maxRepoFieldChars) : ''
  const userRequirements = typeof payload.userRequirements === 'string'
    ? payload.userRequirements.trim().slice(0, LIMITS.maxRequirementsChars)
    : ''
  const locale = typeof payload.locale === 'string' ? payload.locale.trim().slice(0, LIMITS.maxLocaleChars) : ''
  const recentCommits = Array.isArray(payload.recentCommits)
    ? payload.recentCommits
      .filter(item => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim().slice(0, LIMITS.maxRecentCommitChars))
      .slice(0, LIMITS.maxRecentCommits)
    : []
  return {
    repo: { name, branch },
    staged: payload.staged === true,
    files,
    diff,
    diffTruncated,
    userRequirements,
    locale,
    recentCommits,
  }
}

/**
 * Validate the browser's "open in Code Server" request. The path may be
 * relative to the Session's workspace; the Host resolves it before calling
 * the extension's control server.
 */
function normalizeOpenAtRequest(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw protocolError(400, 'Unsupported open-at request')
  }
  const path = typeof payload.path === 'string' ? payload.path : ''
  if (path.trim() === '') throw protocolError(400, 'open-at requires a file path')
  const line = Number.isInteger(payload.line) && payload.line >= 1 ? payload.line : 1
  const endLine = Number.isInteger(payload.endLine) && payload.endLine >= line ? payload.endLine : line
  return { path, line, endLine }
}

module.exports = {
  API_PREFIX,
  MESSAGE_TYPES,
  REQUEST_TYPES,
  requestSpec,
  ENV_NAMES,
  LIMITS,
  DRAG_TYPES,
  DRAG_MESSAGE_MARK,
  DRAG_MESSAGE_FIELD,
  DRAG_PAYLOAD_FIELDS,
  protocolError,
  normalizeSelection,
  normalizeFollowStateRequest,
  normalizeSetFollowRequest,
  normalizeCommitMessageRequest,
  normalizeOpenAtRequest,
}
