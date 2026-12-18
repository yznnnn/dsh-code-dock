import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function loadClient() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let registration
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value) { registration = value },
      },
    },
  })
  assert.equal(registration?.id, '@local/dsh-code-server')
  return registration.factory(specifier => {
    assert.equal(specifier, 'react')
    return { createElement: () => null }
  })
}

test('formats an inserted reference with only the absolute path and line range', () => {
  const { markdownFor } = loadClient()
  const text = markdownFor({
    absolutePath: 'C:\\work\\src\\index.js',
    relativePath: 'src/index.js',
    startLine: 9,
    endLine: 21,
    text: 'const secret = 1',
    languageId: 'javascript',
  })
  assert.equal(text, '`C:\\work\\src\\index.js:9-21`\n')
  assert.ok(!text.includes('const secret = 1'))
  assert.ok(!text.includes('```'))
  assert.equal(
    markdownFor({ absolutePath: '/work/src/index.js', startLine: 4, endLine: 4 }),
    '`/work/src/index.js:4`\n',
  )
})

test('inserts the reference through the guarded insertion API without the selected code', () => {
  const { insertSelection } = loadClient()
  const span = { start: 0, end: 0, draftRev: 1 }
  const calls = []
  const inputActions = {
    captureInsertion: () => span,
    insertText(text, at) {
      calls.push({ text, at })
      return true
    },
    insertQuote() {
      throw new Error('should not fall back to a quote')
    },
  }
  const event = { absolutePath: '/work/src/index.js', startLine: 9, endLine: 21, text: 'raw text' }
  assert.equal(insertSelection(inputActions, event), true)
  assert.deepEqual(calls, [{ text: '`/work/src/index.js:9-21`\n', at: span }])
})

test('retries instead of quoting when the guarded insertion is refused', () => {
  const { insertSelection } = loadClient()
  const quoted = []
  const inputActions = {
    captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }),
    insertText: () => false,
    insertQuote(text) {
      quoted.push(text)
      return true
    },
  }
  assert.equal(
    insertSelection(inputActions, { absolutePath: '/work/a.js', startLine: 1, endLine: 2 }),
    false,
  )
  assert.deepEqual(quoted, [])
})

test('falls back to quoting the reference when insertText is unavailable', () => {
  const { insertSelection } = loadClient()
  const quoted = []
  const inputActions = {
    insertQuote(text) {
      quoted.push(text)
      return true
    },
  }
  assert.equal(
    insertSelection(inputActions, { absolutePath: '/work/a.js', startLine: 1, endLine: 2 }),
    true,
  )
  assert.deepEqual(quoted, ['`/work/a.js:1-2`\n'])
})
