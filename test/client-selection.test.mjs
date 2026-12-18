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

function fakeTransfer(values) {
  const map = new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]))
  return {
    types: Object.keys(values),
    getData(type) { return map.get(String(type).toLowerCase()) ?? '' },
  }
}

test('formats the fallback text with only the absolute path and line range', () => {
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

test('builds a file reference chip labelled with the path tail and line range', () => {
  const { selectionReference } = loadClient()
  const reference = selectionReference({
      absolutePath: 'C:\\work\\src\\index.js',
      relativePath: 'src/index.js',
      startLine: 9,
      endLine: 21,
      text: 'const secret = 1',
    })
  assert.deepEqual(JSON.parse(JSON.stringify(reference)), {
      source: 'code-server-selection',
      ref: '`C:\\work\\src\\index.js:9-21`',
      label: 'index.js 9-21',
      appearance: 'file',
      clipboardText: '`C:\\work\\src\\index.js:9-21`',
    })
  assert.equal(
    selectionReference({ absolutePath: '/work/src/index.js', startLine: 4, endLine: 4 }).label,
    'index.js 4',
  )
  assert.equal(
    selectionReference({ absolutePath: '/work/some-dir/file.test.ts', startLine: 7, endLine: 8 }).label,
    'file.test.ts 7-8',
  )
})

test('inserts a file reference chip through the session input facade', () => {
  const { insertSelection } = loadClient()
  const added = []
  const sessionInput = {
    canInsertReferences: () => true,
    addReferences(references) {
      added.push(...references)
      return true
    },
    focus() {
      throw new Error('should not change focus')
    },
  }
  const inputActions = {
    insertText() {
      throw new Error('should not use the text fallback')
    },
  }
  const event = { absolutePath: '/work/src/index.js', startLine: 9, endLine: 21, text: 'raw text' }
  assert.equal(insertSelection(inputActions, event, sessionInput), true)
  assert.deepEqual(JSON.parse(JSON.stringify(added)), [{
    source: 'code-server-selection',
    ref: '`/work/src/index.js:9-21`',
    label: 'index.js 9-21',
    appearance: 'file',
    clipboardText: '`/work/src/index.js:9-21`',
  }])
})

test('waits for an editable composer before adding a reference chip', () => {
  const { insertSelection } = loadClient()
  const calls = []
  const sessionInput = {
    canInsertReferences: () => false,
    addReferences() {
      calls.push('addReferences')
      return true
    },
  }
  const inputActions = {
    captureInsertion: () => ({}),
    insertText() {
      calls.push('insertText')
      return true
    },
  }
  assert.equal(
    insertSelection(inputActions, { absolutePath: '/work/a.js', startLine: 1, endLine: 2 }, sessionInput),
    false,
  )
  assert.deepEqual(calls, [])
})

test('does not fall back to plain text when reference insertion is refused', () => {
  const { insertSelection } = loadClient()
  let textCalls = 0
  const sessionInput = {
    canInsertReferences: () => true,
    addReferences: () => false,
  }
  const inputActions = {
    captureInsertion: () => ({}),
    insertText: () => {
      textCalls += 1
      return true
    },
  }
  assert.equal(
    insertSelection(inputActions, { absolutePath: '/work/a.js', startLine: 1, endLine: 2 }, sessionInput),
    false,
  )
  assert.equal(textCalls, 0)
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

test('registers a selection reference source with a codec and file preview', async () => {
  const client = loadClient()
  let source
  const opened = []
  const services = {
    slots: {
      inject: (_key, callback) => {
        callback()
        return () => {}
      },
      register: () => () => {},
    },
    sidebarRightTabs: { register: () => () => {} },
    locale: { bind: () => key => key, register: () => () => {} },
    inputTriggers: {
      registerSource(value) {
        source = value
        return () => {}
      },
    },
    sidebarRight: { openResource: address => opened.push(address) },
  }
  const ctx = {
    get(name) { return services[name] },
    effect(callback) {
      callback()
      return () => {}
    },
    inject(_deps, callback) { callback(ctx) },
  }
  client.apply(ctx)
  assert.equal(source.trigger, '@')
  assert.equal(source.name, 'code-server-selection')
  assert.equal(source.showGroupTitle, false)
  assert.deepEqual(Array.from(await source.candidates()), [])
  assert.equal(source.codec.clipboardText('`C:\\work\\index.js:9-21`'), '`C:\\work\\index.js:9-21`')
  assert.equal(await source.codec.serialize('`C:\\work\\index.js:9-21`'), '`C:\\work\\index.js:9-21`')
  assert.equal(
    source.openReference({ sessionId: 'session-1' }, { ref: '`C:\\work\\src\\index.js:9-21`', appearance: 'file' }),
    true,
  )
  assert.deepEqual(opened, ['dsh-resource://file/session/session-1/C:/work/src/index.js'])
  assert.equal(
    source.openReference({ sessionId: 'session-1' }, { ref: 'x', appearance: 'session' }),
    false,
  )
})

test('builds a file reference from an explorer file drag', () => {
  const { dragReferencesFor } = loadClient()
  const refs = dragReferencesFor(fakeTransfer({
    CodeFiles: JSON.stringify(['C:\\work\\src\\index.js']),
    ResourceURLs: JSON.stringify(['file:///c%3A/work/src/index.js']),
    CodeEditors: JSON.stringify([{ resource: 'file:///c%3A/work/src/index.js' }]),
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [{
    source: 'reference',
    ref: '@C:\\work\\src\\index.js',
    label: 'index.js',
    appearance: 'file',
    clipboardText: '@C:\\work\\src\\index.js',
  }])
})

test('builds a folder reference from an explorer directory drag', () => {
  const { dragReferencesFor } = loadClient()
  const refs = dragReferencesFor(fakeTransfer({
    CodeFiles: JSON.stringify(['C:\\work\\src\\components']),
    ResourceURLs: '[]',
    'application/vnd.code.uri-list': 'file:///c%3A/work/src/components',
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [{
    source: 'reference',
    ref: '@C:\\work\\src\\components/',
    label: 'components/',
    appearance: 'folder',
    clipboardText: '@C:\\work\\src\\components/',
  }])
})

test('builds a file reference from an editor tab drag', () => {
  const { dragReferencesFor } = loadClient()
  const refs = dragReferencesFor(fakeTransfer({
    CodeEditors: JSON.stringify([{ resource: 'file:///c%3A/work/src/index.js' }]),
    ResourceURLs: JSON.stringify(['file:///c%3A/work/src/index.js']),
    'application/vnd.code.uri-list': 'file:///c%3A/work/src/index.js',
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [{
    source: 'reference',
    ref: '@c:/work/src/index.js',
    label: 'index.js',
    appearance: 'file',
    clipboardText: '@c:/work/src/index.js',
  }])
})

test('quotes mentions for paths with spaces and keeps file and directory labels', () => {
  const { dragReferencesFor } = loadClient()
  const refs = dragReferencesFor(fakeTransfer({
    CodeFiles: JSON.stringify(['C:\\work\\my dir\\a b.js', 'C:\\work\\my dir']),
    ResourceURLs: JSON.stringify(['file:///c%3A/work/my%20dir/a%20b.js']),
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [
    {
      source: 'reference',
      ref: '@"C:\\work\\my dir\\a b.js"',
      label: 'a b.js',
      appearance: 'file',
      clipboardText: '@"C:\\work\\my dir\\a b.js"',
    },
    {
      source: 'reference',
      ref: '@"C:\\work\\my dir/"',
      label: 'my dir/',
      appearance: 'folder',
      clipboardText: '@"C:\\work\\my dir/"',
    },
  ])
})

test('ignores drags that do not come from code-server', () => {
  const { dragReferencesFor } = loadClient()
  assert.deepEqual(Array.from(dragReferencesFor(fakeTransfer({ 'text/plain': 'hello' }))), [])
  assert.deepEqual(Array.from(dragReferencesFor(null)), [])
})

test('resolves vscode-remote drag URIs from code-server', () => {
  const { dragReferencesFor } = loadClient()
  const readme = 'vscode-remote://127.0.0.1:63184/c%3A/Users/yzn/project/dsh-code-server/README.md'
  const refs = dragReferencesFor(fakeTransfer({
    types: ['text/plain', 'resourceurls', 'codeeditors', 'text/uri-list', 'application/vnd.code.uri-list'],
    ResourceURLs: JSON.stringify([readme]),
    CodeEditors: '[]',
    'application/vnd.code.uri-list': readme,
    'text/uri-list': readme,
    'text/plain': 'README.md',
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [{
    source: 'reference',
    ref: '@c:/Users/yzn/project/dsh-code-server/README.md',
    label: 'README.md',
    appearance: 'file',
    clipboardText: '@c:/Users/yzn/project/dsh-code-server/README.md',
  }])
})

test('treats uri-list entries missing from file hints as directories', () => {
  const { dragReferencesFor } = loadClient()
  const dir = 'vscode-remote://127.0.0.1:63184/c%3A/Users/yzn/project/dsh-code-server/test'
  const refs = dragReferencesFor(fakeTransfer({
    types: ['text/plain', 'text/uri-list', 'application/vnd.code.uri-list'],
    'application/vnd.code.uri-list': dir,
    'text/plain': 'test',
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)), [{
    source: 'reference',
    ref: '@c:/Users/yzn/project/dsh-code-server/test/',
    label: 'test/',
    appearance: 'folder',
    clipboardText: '@c:/Users/yzn/project/dsh-code-server/test/',
  }])
})

test('classifies mixed uri-list entries using the file hints', () => {
  const { dragReferencesFor } = loadClient()
  const dir = 'vscode-remote://127.0.0.1:63184/c%3A/Users/yzn/project/dsh-code-server/test'
  const file = 'vscode-remote://127.0.0.1:63184/c%3A/Users/yzn/project/dsh-code-server/README.md'
  const refs = dragReferencesFor(fakeTransfer({
    types: ['resourceurls', 'application/vnd.code.uri-list'],
    ResourceURLs: JSON.stringify([file]),
    'application/vnd.code.uri-list': `${dir}\r\n${file}`,
  }))
  assert.deepEqual(JSON.parse(JSON.stringify(refs)).map(ref => [ref.label, ref.appearance]), [
    ['test/', 'folder'],
    ['README.md', 'file'],
  ])
})
