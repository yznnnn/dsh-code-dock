import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CODE_SERVER_CONTEXT_TOOL,
  CODE_SERVER_DEFINITION_TOOL,
  CODE_SERVER_FORMAT_TOOL,
  CODE_SERVER_OPEN_TOOL,
  CODE_SERVER_ORGANIZE_IMPORTS_TOOL,
  CODE_SERVER_REFERENCES_TOOL,
  CODE_SERVER_RENAME_TOOL,
  CODE_SERVER_SYMBOLS_TOOL,
  CODE_SERVER_TERMINAL_TOOL,
  createCodeServerContextTool,
  createCodeServerDefinitionTool,
  createCodeServerFormatTool,
  createCodeServerOpenTool,
  createCodeServerOrganizeImportsTool,
  createCodeServerReferencesTool,
  createCodeServerRenameTool,
  createCodeServerSymbolsTool,
  createCodeServerTerminalTool,
} from '../lib/code-server-tool.js'

function fakeManager({ phase = 'running', workspace = 'C:\\work', state = { active: null, activeTab: null, editors: [] }, responses = {} } = {}) {
  const calls = []
  return {
    calls,
    status: () => ({ phase, workspace }),
    editorRequest: async (type, params) => {
      calls.push({ type, params })
      if (type === 'state') return state
      return responses[type]
    },
  }
}

const execFor = sessionId => ({ agent: { session: { id: sessionId } } })

test('code_server_open opens a relative path for the owner session', async () => {
  const manager = fakeManager()
  const tool = createCodeServerOpenTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_OPEN_TOOL)
  assert.deepEqual(tool.parameters.required, ['path'])
  const value = await tool.execute({ path: 'src\\a.ts', line: 5, endLine: 9 }, execFor('s1'))
  assert.deepEqual(value, { ok: true, path: 'C:\\work\\src\\a.ts', line: 5, endLine: 9 })
  assert.deepEqual(manager.calls, [{ type: 'open', params: { path: 'C:\\work\\src\\a.ts', line: 5, endLine: 9 } }])
  assert.match(tool.output.render({}, value)[0].text, /Opened/)
})

test('code_server_open keeps absolute paths and defaults the line', async () => {
  const manager = fakeManager()
  const tool = createCodeServerOpenTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const value = await tool.execute({ path: 'D:\\elsewhere\\b.ts' }, execFor('s1'))
  assert.deepEqual(value, { ok: true, path: 'D:\\elsewhere\\b.ts', line: 1, endLine: 1 })
  assert.deepEqual(manager.calls[0], { type: 'open', params: { path: 'D:\\elsewhere\\b.ts', line: 1, endLine: 1 } })
})

test('code_server_open refuses when the Code Server tab is not available', async () => {
  const manager = fakeManager()
  const tool = createCodeServerOpenTool({ manager, getOwner: () => undefined })
  await assert.rejects(tool.execute({ path: 'a.ts' }, execFor('s1')), /not open/)
  assert.equal(manager.calls.length, 0)
})

test('code_server_open works from any session (for example a subagent)', async () => {
  const manager = fakeManager()
  const tool = createCodeServerOpenTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const value = await tool.execute({ path: 'a.ts', line: 2 }, execFor('subagent-session'))
  assert.deepEqual(value, { ok: true, path: 'C:\\work\\a.ts', line: 2, endLine: 2 })
  assert.equal(manager.calls.length, 1)
})

test('code_server_open refuses a stopped server and an empty path', async () => {
  const manager = fakeManager()
  const tool = createCodeServerOpenTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const stopped = createCodeServerOpenTool({ manager: fakeManager({ phase: 'stopped' }), getOwner: () => ({ sessionId: 's1' }) })
  await assert.rejects(stopped.execute({ path: 'a.ts' }, execFor('s1')), /not running/)
  await assert.rejects(tool.execute({ path: '' }, execFor('s1')), /path is required/)
  assert.equal(manager.calls.length, 0)
})

test('code_server_context returns the active editor state from the state query', async () => {
  const state = {
    active: {
      path: 'C:\\work\\a.ts',
      languageId: 'typescript',
      isDirty: true,
      selection: { startLine: 2, endLine: 4, startColumn: 1, endColumn: 10 },
      visibleRange: { startLine: 1, endLine: 40 },
    },
    activeTab: { kind: 'text', path: 'C:\\work\\a.ts' },
    editors: ['C:\\work\\a.ts'],
  }
  const manager = fakeManager({ state })
  const tool = createCodeServerContextTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_CONTEXT_TOOL)
  const value = await tool.execute({}, execFor('s1'))
  assert.deepEqual(value, state)
  assert.deepEqual(manager.calls, [{ type: 'state', params: undefined }])
  assert.match(tool.output.render({}, value)[0].text, /Active editor: C:\\work\\a\.ts/)
  assert.match(tool.output.render({}, value)[0].text, /unsaved/)
  assert.match(tool.output.render({}, value)[0].text, /visible lines 1-40/)
  assert.match(tool.output.render({}, value)[0].text, /columns 1-10/)
})

test('code_server_context reports a diff tab as the active tab', async () => {
  const state = { active: null, activeTab: { kind: 'diff', original: 'dsh-code-server-diff:/1/before/a.ts', modified: 'dsh-code-server-diff:/1/after/a.ts' }, editors: [] }
  const manager = fakeManager({ state })
  const tool = createCodeServerContextTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const value = await tool.execute({}, execFor('s1'))
  assert.match(tool.output.render({}, value)[0].text, /Active tab: diff/)
})

test('code_server_context renders a state with no active editor', async () => {
  const manager = fakeManager({ state: { active: null, activeTab: null, editors: [] } })
  const tool = createCodeServerContextTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const value = await tool.execute({}, execFor('s1'))
  assert.match(tool.output.render({}, value)[0].text, /No active text editor/)
})

test('code_server_context refuses when Code Server is not open or not running', async () => {
  const manager = fakeManager()
  const tool = createCodeServerContextTool({ manager, getOwner: () => undefined })
  await assert.rejects(tool.execute({}, execFor('s1')), /not open/)
  const stopped = createCodeServerContextTool({ manager: fakeManager({ phase: 'stopped' }), getOwner: () => ({ sessionId: 's1' }) })
  await assert.rejects(stopped.execute({}, execFor('s1')), /not running/)
})

test('code_server_definition resolves a relative path and returns locations', async () => {
  const locations = [{ path: 'C:\\work\\lib\\a.ts', line: 3, column: 5, endLine: 3, endColumn: 12 }]
  const manager = fakeManager({ responses: { definition: { locations } } })
  const tool = createCodeServerDefinitionTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_DEFINITION_TOOL)
  const value = await tool.execute({ path: 'src\\a.ts', line: 10, column: 4 }, execFor('s1'))
  assert.deepEqual(value, { locations })
  assert.deepEqual(manager.calls, [{ type: 'definition', params: { path: 'C:\\work\\src\\a.ts', line: 10, column: 4 } }])
  assert.match(tool.output.render({}, value)[0].text, /C:\\work\\lib\\a\.ts:3:5/)
})

test('code_server_definition without a path omits the position (active editor cursor)', async () => {
  const manager = fakeManager({ responses: { definition: { locations: [] } } })
  const tool = createCodeServerDefinitionTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const value = await tool.execute({}, execFor('s1'))
  assert.deepEqual(value, { locations: [] })
  assert.deepEqual(manager.calls, [{ type: 'definition', params: {} }])
  assert.match(tool.output.render({}, value)[0].text, /No definition found/)
})

test('code_server_references returns locations and renders a count', async () => {
  const locations = [
    { path: 'C:\\work\\a.ts', line: 1, column: 1, endLine: 1, endColumn: 5 },
    { path: 'C:\\work\\b.ts', line: 2, column: 3, endLine: 2, endColumn: 8 },
  ]
  const manager = fakeManager({ responses: { references: { locations } } })
  const tool = createCodeServerReferencesTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_REFERENCES_TOOL)
  const value = await tool.execute({ path: 'a.ts', line: 1, column: 1 }, execFor('s1'))
  assert.deepEqual(value, { locations })
  assert.match(tool.output.render({}, value)[0].text, /2 references/)
})

test('code_server_symbols returns document symbols and renders an outline', async () => {
  const symbols = [
    { name: 'foo', kind: 'function', startLine: 1, endLine: 5, depth: 0 },
    { name: 'bar', kind: 'class', startLine: 7, endLine: 20, depth: 0, detail: 'detail' },
  ]
  const manager = fakeManager({ responses: { documentSymbol: { symbols } } })
  const tool = createCodeServerSymbolsTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_SYMBOLS_TOOL)
  const value = await tool.execute({ path: 'src\\a.ts' }, execFor('s1'))
  assert.deepEqual(value, { symbols })
  assert.deepEqual(manager.calls, [{ type: 'documentSymbol', params: { path: 'C:\\work\\src\\a.ts' } }])
  assert.match(tool.output.render({}, value)[0].text, /foo \(function\) 1-5/)
})

test('symbol tools refuse when Code Server is not available', async () => {
  const manager = fakeManager()
  const tool = createCodeServerDefinitionTool({ manager, getOwner: () => undefined })
  await assert.rejects(tool.execute({}, execFor('s1')), /not open/)
  const stopped = createCodeServerDefinitionTool({ manager: fakeManager({ phase: 'stopped' }), getOwner: () => ({ sessionId: 's1' }) })
  await assert.rejects(stopped.execute({}, execFor('s1')), /not running/)
})

test('code_server_terminal run/list/read/stop delegate to the terminal requests', async () => {
  const responses = {
    terminalRun: { id: 't1', name: 'dev', command: 'npm run dev', running: true },
    terminalList: { terminals: [{ id: 't1', name: 'dev', command: 'npm run dev', running: true }] },
    terminalRead: { id: 't1', name: 'dev', command: 'npm run dev', running: true, output: 'listening on :3000' },
    terminalStop: { id: 't1', stopped: true },
  }
  const manager = fakeManager({ responses })
  const tool = createCodeServerTerminalTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(tool.name, CODE_SERVER_TERMINAL_TOOL)

  const run = await tool.execute({ action: 'run', command: 'npm run dev', name: 'dev' }, execFor('s1'))
  assert.deepEqual(run, responses.terminalRun)
  assert.match(tool.output.render({}, run)[0].text, /Started terminal t1/)

  const list = await tool.execute({ action: 'list' }, execFor('s1'))
  assert.deepEqual(list, responses.terminalList)
  assert.match(tool.output.render({}, list)[0].text, /t1 running/)

  const read = await tool.execute({ action: 'read', id: 't1' }, execFor('s1'))
  assert.deepEqual(read, responses.terminalRead)
  assert.match(tool.output.render({}, read)[0].text, /listening on :3000/)

  const stop = await tool.execute({ action: 'stop', id: 't1' }, execFor('s1'))
  assert.deepEqual(stop, responses.terminalStop)
  assert.match(tool.output.render({}, stop)[0].text, /Stopped terminal t1/)

  assert.deepEqual(manager.calls, [
    { type: 'terminalRun', params: { command: 'npm run dev', name: 'dev' } },
    { type: 'terminalList', params: undefined },
    { type: 'terminalRead', params: { id: 't1' } },
    { type: 'terminalStop', params: { id: 't1' } },
  ])
})

test('code_server_terminal validates its arguments', async () => {
  const manager = fakeManager()
  const tool = createCodeServerTerminalTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  await assert.rejects(tool.execute({ action: 'run' }, execFor('s1')), /command is required/)
  await assert.rejects(tool.execute({ action: 'read' }, execFor('s1')), /id is required/)
  await assert.rejects(tool.execute({ action: 'bogus' }, execFor('s1')), /action must be/)
})

test('code_server_format, rename and organize_imports delegate and render', async () => {
  const responses = {
    format: { path: 'C:\\work\\a.ts', changed: true, edits: 2 },
    rename: { changed: true, files: ['C:\\work\\a.ts', 'C:\\work\\b.ts'] },
    organizeImports: { path: 'C:\\work\\a.ts', changed: true },
  }
  const manager = fakeManager({ responses })
  const format = createCodeServerFormatTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const rename = createCodeServerRenameTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  const organize = createCodeServerOrganizeImportsTool({ manager, getOwner: () => ({ sessionId: 's1' }) })
  assert.equal(format.name, CODE_SERVER_FORMAT_TOOL)
  assert.equal(rename.name, CODE_SERVER_RENAME_TOOL)
  assert.equal(organize.name, CODE_SERVER_ORGANIZE_IMPORTS_TOOL)

  const f = await format.execute({ path: 'a.ts' }, execFor('s1'))
  assert.deepEqual(f, responses.format)
  assert.match(format.output.render({}, f)[0].text, /Formatted C:\\work\\a\.ts \(2 edits\)/)

  const r = await rename.execute({ path: 'a.ts', line: 3, column: 5, newName: 'bar' }, execFor('s1'))
  assert.deepEqual(r, responses.rename)
  assert.match(rename.output.render({}, r)[0].text, /Renamed in 2 file/)

  const o = await organize.execute({ path: 'a.ts' }, execFor('s1'))
  assert.deepEqual(o, responses.organizeImports)
  assert.match(organize.output.render({}, o)[0].text, /Organized imports/)

  assert.deepEqual(manager.calls, [
    { type: 'format', params: { path: 'C:\\work\\a.ts' } },
    { type: 'rename', params: { path: 'C:\\work\\a.ts', line: 3, column: 5, newName: 'bar' } },
    { type: 'organizeImports', params: { path: 'C:\\work\\a.ts' } },
  ])
})
