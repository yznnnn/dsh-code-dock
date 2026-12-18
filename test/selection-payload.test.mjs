import assert from 'node:assert/strict'
import test from 'node:test'

import selection from '../extension/selection.js'

const { selectionPayload } = selection

function editor(absolutePath, lines, selection) {
  return {
    document: {
      uri: { fsPath: absolutePath },
      lineAt(line) { return { text: lines[line] ?? '' } },
      getText() { return lines.join('\n') },
    },
    selection,
  }
}

test('sends only the absolute path and 1-based line range of a selection', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
  const payload = selectionPayload(editor('C:\\work\\src\\index.js', lines, {
    isEmpty: false,
    start: { line: 8, character: 4 },
    end: { line: 20, character: 3 },
    active: { line: 20, character: 3 },
  }))
  assert.deepEqual(payload, {
    type: 'selection',
    absolutePath: 'C:\\work\\src\\index.js',
    startLine: 9,
    endLine: 21,
  })
  assert.deepEqual(Object.keys(payload).sort(), ['absolutePath', 'endLine', 'startLine', 'type'])
})

test('excludes the empty trailing line when a selection ends at column zero', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
  const payload = selectionPayload(editor('/work/src/index.js', lines, {
    isEmpty: false,
    start: { line: 8, character: 0 },
    end: { line: 20, character: 0 },
    active: { line: 20, character: 0 },
  }))
  assert.deepEqual(payload, {
    type: 'selection',
    absolutePath: '/work/src/index.js',
    startLine: 9,
    endLine: 20,
  })
})

test('uses the active line when the selection is empty or only the line is requested', () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`)
  const empty = { isEmpty: true, active: { line: 4, character: 2 }, start: { line: 4, character: 2 }, end: { line: 4, character: 2 } }
  assert.deepEqual(selectionPayload(editor('/work/a.js', lines, empty)), {
    type: 'selection',
    absolutePath: '/work/a.js',
    startLine: 5,
    endLine: 5,
  })
  const selected = { isEmpty: false, active: { line: 6, character: 1 }, start: { line: 1, character: 0 }, end: { line: 3, character: 0 } }
  assert.deepEqual(selectionPayload(editor('/work/a.js', lines, selected), true), {
    type: 'selection',
    absolutePath: '/work/a.js',
    startLine: 7,
    endLine: 7,
  })
})

test('returns undefined for an empty selected line', () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`)
  lines[4] = ''
  const empty = { isEmpty: true, active: { line: 4, character: 0 }, start: { line: 4, character: 0 }, end: { line: 4, character: 0 } }
  assert.equal(selectionPayload(editor('/work/a.js', lines, empty)), undefined)
})
