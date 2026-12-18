import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeSelection } from '../index.js'

test('normalizes a selection to its absolute path and line range', () => {
  assert.deepEqual(
    normalizeSelection({ type: 'selection', absolutePath: 'C:\\work\\src\\index.js', startLine: 9, endLine: 21 }),
    { type: 'selection', absolutePath: 'C:\\work\\src\\index.js', startLine: 9, endLine: 21 },
  )
})

test('drops raw selection text and editor metadata from the event', () => {
  const normalized = normalizeSelection({
    type: 'selection',
    text: 'const secret = 1',
    absolutePath: '/work/src/index.js',
    relativePath: 'src/index.js',
    startLine: 9,
    endLine: 9,
    languageId: 'javascript',
    documentVersion: 12,
  })
  assert.deepEqual(normalized, {
    type: 'selection',
    absolutePath: '/work/src/index.js',
    startLine: 9,
    endLine: 9,
  })
})

test('rejects selections without a path or with an invalid line range', () => {
  assert.throws(
    () => normalizeSelection({ type: 'selection', startLine: 1, endLine: 1 }),
    /file path/,
  )
  assert.throws(
    () => normalizeSelection({ type: 'selection', absolutePath: '/work/a.js', startLine: 3, endLine: 2 }),
    /line range/,
  )
  assert.throws(
    () => normalizeSelection({ type: 'selection', absolutePath: '/work/a.js', startLine: 0, endLine: 1 }),
    /line range/,
  )
  assert.throws(() => normalizeSelection({ type: 'other' }), /Unsupported bridge event/)
})
