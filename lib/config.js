import z from '@deepseek-ai/schemastery'

import { normalizeVersion } from './platform.js'

const DEFAULTS = Object.freeze({
  version: '4.150.0',
  installDir: '',
  allowFileEdits: false,
  allowTerminal: false,
  followByDefault: true,
  requestTimeoutMs: 30_000,
  healthTimeoutMs: 30_000,
  maxFollowDiffChars: 1_000_000,
})

function integer(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * Native Schemastery schema. DSH's Config inspector can render this schema,
 * unlike a hand-written Standard Schema implementation.
 */
export const Config = z.object({
  version: z.string().default(DEFAULTS.version).description('Pinned code-server version.'),
  installDir: z.string().default(DEFAULTS.installDir).description('Runtime and data directory; empty uses ~/.dsh/code-server.'),
  allowFileEdits: z.boolean().default(DEFAULTS.allowFileEdits).description('Expose Code Server format/rename/organize-import tools; does not change DSH native edit tools.'),
  allowTerminal: z.boolean().default(DEFAULTS.allowTerminal).description('Expose the visible Code Server integrated-terminal tool; does not change DSH native shell tools.'),
  followByDefault: z.boolean().default(DEFAULTS.followByDefault).description('Initial state of follow-DSH-modification mode.'),
  requestTimeoutMs: z.number().default(DEFAULTS.requestTimeoutMs).description('Editor request timeout in milliseconds.'),
  healthTimeoutMs: z.number().default(DEFAULTS.healthTimeoutMs).description('code-server health timeout in milliseconds.'),
  maxFollowDiffChars: z.number().default(DEFAULTS.maxFollowDiffChars).description('Maximum before+after text for a follow-DSH diff.'),
})

/**
 * Validate and normalize the plugin's user configuration.
 *
 * Schemastery owns the native schema (so DSH can inspect it); this function
 * adds the semantic version check and bounded numeric ranges.
 */
export function normalizeConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config must be an object')
  for (const key of Object.keys(raw)) {
    if (!(key in DEFAULTS)) throw new Error(`Unknown config field: ${key}`)
  }
  const value = Config(raw)
  return {
    version: normalizeVersion(value.version),
    installDir: value.installDir,
    allowFileEdits: value.allowFileEdits,
    allowTerminal: value.allowTerminal,
    followByDefault: value.followByDefault,
    requestTimeoutMs: integer(value.requestTimeoutMs, 'requestTimeoutMs', 1_000, 300_000),
    healthTimeoutMs: integer(value.healthTimeoutMs, 'healthTimeoutMs', 1_000, 300_000),
    maxFollowDiffChars: integer(value.maxFollowDiffChars, 'maxFollowDiffChars', 1_000, 5_000_000),
  }
}

export { DEFAULTS as CONFIG_DEFAULTS }
