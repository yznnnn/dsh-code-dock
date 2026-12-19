import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { normalizeEditorAction } = require('../extension/editor-actions.js')

test('normalizes open actions and clamps the line range', () => {
  assert.deepEqual(normalizeEditorAction({ type: 'open', path: 'C:\\w\\a.ts' }), {
    type: 'open',
    path: 'C:\\w\\a.ts',
    line: 1,
    endLine: 1,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'open', path: 'a.ts', line: 5, endLine: 9 }), {
    type: 'open',
    path: 'a.ts',
    line: 5,
    endLine: 9,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'open', path: 'a.ts', line: 0, endLine: 3 }), {
    type: 'open',
    path: 'a.ts',
    line: 1,
    endLine: 3,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'open', path: 'a.ts', line: 5, endLine: 2 }), {
    type: 'open',
    path: 'a.ts',
    line: 5,
    endLine: 5,
  })
})

test('normalizes diff actions', () => {
  assert.deepEqual(normalizeEditorAction({ type: 'diff', path: 'a.ts', before: 'old', after: 'new' }), {
    type: 'diff',
    path: 'a.ts',
    before: 'old',
    after: 'new',
  })
})

test('normalizes the state query action', () => {
  assert.deepEqual(normalizeEditorAction({ type: 'state' }), { type: 'state' })
})

test('normalizes symbol query actions with optional position fields', () => {
  assert.deepEqual(normalizeEditorAction({ type: 'definition' }), {
    type: 'definition',
    path: undefined,
    line: undefined,
    column: undefined,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'references', path: 'a.ts', line: 5, column: 7 }), {
    type: 'references',
    path: 'a.ts',
    line: 5,
    column: 7,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'definition', path: 'a.ts', line: 0, column: -1 }), {
    type: 'definition',
    path: 'a.ts',
    line: undefined,
    column: undefined,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'documentSymbol', path: 'a.ts' }), {
    type: 'documentSymbol',
    path: 'a.ts',
  })
  assert.deepEqual(normalizeEditorAction({ type: 'documentSymbol' }), {
    type: 'documentSymbol',
    path: undefined,
  })
})

test('rejects malformed and unknown editor actions', () => {
  assert.throws(() => normalizeEditorAction(null), /object/)
  assert.throws(() => normalizeEditorAction([]), /object/)
  assert.throws(() => normalizeEditorAction({ type: 'nope' }), /unsupported editor action/)
  assert.throws(() => normalizeEditorAction({ type: 'open' }), /path/)
  assert.throws(() => normalizeEditorAction({ type: 'diff', path: 'a.ts', before: 1, after: 'x' }), /before and after/)
  assert.throws(() => normalizeEditorAction({ type: 'diff', path: '' }), /path/)
})

test('normalizes terminal, format, rename and organizeImports actions', () => {
  assert.deepEqual(normalizeEditorAction({ type: 'terminalRun', command: 'npm run dev' }), {
    type: 'terminalRun',
    command: 'npm run dev',
    name: undefined,
  })
  assert.deepEqual(normalizeEditorAction({ type: 'terminalRun', command: 'npm test', name: 'tests' }), {
    type: 'terminalRun',
    command: 'npm test',
    name: 'tests',
  })
  assert.throws(() => normalizeEditorAction({ type: 'terminalRun' }), /command/)
  assert.deepEqual(normalizeEditorAction({ type: 'terminalList' }), { type: 'terminalList' })
  assert.deepEqual(normalizeEditorAction({ type: 'terminalRead', id: 't1' }), { type: 'terminalRead', id: 't1' })
  assert.deepEqual(normalizeEditorAction({ type: 'terminalStop', id: 't1' }), { type: 'terminalStop', id: 't1' })
  assert.throws(() => normalizeEditorAction({ type: 'terminalRead' }), /id/)
  assert.deepEqual(normalizeEditorAction({ type: 'format' }), { type: 'format', path: undefined })
  assert.deepEqual(normalizeEditorAction({ type: 'format', path: 'a.ts' }), { type: 'format', path: 'a.ts' })
  assert.deepEqual(normalizeEditorAction({ type: 'organizeImports', path: 'a.ts' }), { type: 'organizeImports', path: 'a.ts' })
  assert.deepEqual(normalizeEditorAction({ type: 'rename', path: 'a.ts', line: 3, column: 5, newName: 'bar' }), {
    type: 'rename',
    path: 'a.ts',
    line: 3,
    column: 5,
    newName: 'bar',
  })
  assert.throws(() => normalizeEditorAction({ type: 'rename', path: 'a.ts' }), /newName/)
})
