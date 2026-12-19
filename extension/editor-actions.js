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
  if (payload.type === 'definition' || payload.type === 'references') {
    return {
      type: payload.type,
      path: typeof payload.path === 'string' && payload.path !== '' ? payload.path : undefined,
      line: Number.isInteger(payload.line) && payload.line >= 1 ? payload.line : undefined,
      column: Number.isInteger(payload.column) && payload.column >= 1 ? payload.column : undefined,
    }
  }
  if (payload.type === 'documentSymbol') {
    return {
      type: 'documentSymbol',
      path: typeof payload.path === 'string' && payload.path !== '' ? payload.path : undefined,
    }
  }
  if (payload.type === 'terminalRun') {
    if (typeof payload.command !== 'string' || payload.command.trim() === '') throw new Error('terminalRun requires a command')
    return {
      type: 'terminalRun',
      command: payload.command,
      name: typeof payload.name === 'string' && payload.name !== '' ? payload.name : undefined,
    }
  }
  if (payload.type === 'terminalList') return { type: 'terminalList' }
  if (payload.type === 'terminalRead' || payload.type === 'terminalStop') {
    if (typeof payload.id !== 'string' || payload.id === '') throw new Error(`${payload.type} requires an id`)
    return { type: payload.type, id: payload.id }
  }
  if (payload.type === 'format' || payload.type === 'organizeImports') {
    return {
      type: payload.type,
      path: typeof payload.path === 'string' && payload.path !== '' ? payload.path : undefined,
    }
  }
  if (payload.type === 'rename') {
    if (typeof payload.newName !== 'string' || payload.newName === '') throw new Error('rename requires newName')
    return {
      type: 'rename',
      path: typeof payload.path === 'string' && payload.path !== '' ? payload.path : undefined,
      line: Number.isInteger(payload.line) && payload.line >= 1 ? payload.line : undefined,
      column: Number.isInteger(payload.column) && payload.column >= 1 ? payload.column : undefined,
      newName: payload.newName,
    }
  }
  throw new Error(`unsupported editor action: ${String(payload.type)}`)
}

module.exports = { normalizeEditorAction }
