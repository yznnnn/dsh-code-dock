'use strict'

/**
 * Host→extension editor actions.
 *
 * The control server accepts one POST /request envelope: `{ type, ...params }`.
 * This module is the single validation/dispatch boundary: it narrows the
 * payload to a known action and normalizes its fields so the HTTP handler can
 * switch on `type` without trusting the request shape.
 */

function normalizeEditorAction(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('editor action must be an object')
  }
  if (payload.type === 'open') {
    if (typeof payload.path !== 'string' || payload.path === '') throw new Error('open requires a path')
    const line = Number.isInteger(payload.line) && payload.line >= 1 ? payload.line : 1
    const endLine = Number.isInteger(payload.endLine) && payload.endLine >= line ? payload.endLine : line
    return { type: 'open', path: payload.path, line, endLine }
  }
  if (payload.type === 'diff') {
    if (typeof payload.path !== 'string' || payload.path === '') throw new Error('diff requires a path')
    if (typeof payload.before !== 'string' || typeof payload.after !== 'string') {
      throw new Error('diff requires before and after text')
    }
    return { type: 'diff', path: payload.path, before: payload.before, after: payload.after }
  }
  if (payload.type === 'state') return { type: 'state' }
  throw new Error(`unsupported editor action: ${String(payload.type)}`)
}

module.exports = { normalizeEditorAction }
