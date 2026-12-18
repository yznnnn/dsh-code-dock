import assert from 'node:assert/strict'
import test from 'node:test'

import { changedLineRange, fileEditsFromToolResult } from '../lib/follow-agent.js'

test('changedLineRange covers a replaced line', () => {
  const before = 'line1\nline2\nline3\nline4\nline5\n'
  const after = 'line1\nline2\nchanged\nline4\nline5\n'
  assert.deepEqual(changedLineRange(before, after), { startLine: 3, endLine: 3 })
})

test('changedLineRange covers an inserted line', () => {
  assert.deepEqual(changedLineRange('a\nb\n', 'a\nx\nb\n'), { startLine: 2, endLine: 2 })
  assert.deepEqual(changedLineRange('a\nb\n', 'a\nb\nc\n'), { startLine: 3, endLine: 3 })
})

test('changedLineRange covers a deletion and a multi-line replacement', () => {
  assert.deepEqual(changedLineRange('a\nb\nc\n', 'a\nc\n'), { startLine: 2, endLine: 2 })
  assert.deepEqual(changedLineRange('a\nb\nc\nd\ne\n', 'a\nb\nX\nY\nd\ne\n'), { startLine: 3, endLine: 4 })
})

test('changedLineRange handles new files and identical text', () => {
  assert.deepEqual(changedLineRange(null, 'a\nb\n'), { startLine: 1, endLine: 2 })
  assert.equal(changedLineRange('same\n', 'same\n'), undefined)
  assert.equal(changedLineRange('same\n', undefined), undefined)
})

test('fileEditsFromToolResult reads edit and write values', () => {
  const edit = {
    isError: false,
    meta: { path: 'C:\\w\\a.ts', diffs: [{ path: 'C:\\w\\a.ts', oldText: 'x', newText: 'y' }] },
    value: { path: 'C:\\w\\a.ts', before: 'x', after: 'y' },
  }
  assert.deepEqual(fileEditsFromToolResult(edit), [{ path: 'C:\\w\\a.ts', before: 'x', after: 'y' }])
  const write = {
    isError: false,
    meta: { path: 'C:\\w\\b.ts', diffs: [], operation: 'create' },
    value: { path: 'C:\\w\\b.ts', operation: 'create', before: null, after: 'hi\n' },
  }
  assert.deepEqual(fileEditsFromToolResult(write), [{ path: 'C:\\w\\b.ts', before: null, after: 'hi\n' }])
})

test('fileEditsFromToolResult reads apply_patch changes and skips deletions', () => {
  const result = {
    isError: false,
    meta: { diffs: [], stopped: false },
    value: {
      phase: 'commit',
      cancelled: false,
      affectedPaths: ['C:\\w\\a.ts', 'C:\\w\\b.ts', 'C:\\w\\c.ts'],
      operations: [
        { index: 0, kind: 'update', path: 'C:\\w\\a.ts', status: 'completed', changes: [{ path: 'C:\\w\\a.ts', before: 'old', after: 'new' }] },
        { index: 1, kind: 'add', path: 'C:\\w\\b.ts', status: 'completed', changes: [{ path: 'C:\\w\\b.ts', before: null, after: 'new file' }] },
        { index: 2, kind: 'delete', path: 'C:\\w\\c.ts', status: 'completed', changes: [{ path: 'C:\\w\\c.ts', before: 'x', after: null }] },
      ],
    },
  }
  assert.deepEqual(fileEditsFromToolResult(result), [
    { path: 'C:\\w\\a.ts', before: 'old', after: 'new' },
    { path: 'C:\\w\\b.ts', before: null, after: 'new file' },
  ])
})

test('fileEditsFromToolResult ignores failed results and non-edit tools', () => {
  assert.deepEqual(fileEditsFromToolResult({ isError: true, meta: { diffs: [] }, value: { path: 'a', before: '', after: '' } }), [])
  assert.deepEqual(fileEditsFromToolResult({ isError: false, value: { path: 'a', before: '', after: '' } }), [])
  assert.deepEqual(fileEditsFromToolResult({ isError: false, meta: { diffs: [] }, value: { cwd: 'C:\\w' } }), [])
  assert.deepEqual(fileEditsFromToolResult(undefined), [])
})
