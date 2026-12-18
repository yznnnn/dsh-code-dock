import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CODE_SERVER_CONTEXT_TOOL,
  CODE_SERVER_OPEN_TOOL,
  createCodeServerContextTool,
  createCodeServerOpenTool,
} from '../lib/code-server-tool.js'

function fakeManager({ phase = 'running', workspace = 'C:\\work', state = { active: null, editors: [] } } = {}) {
  const calls = []
  return {
    calls,
    status: () => ({ phase, workspace }),
    editorRequest: async (type, params) => {
      calls.push({ type, params })
      return type === 'state' ? state : undefined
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
    active: { path: 'C:\\work\\a.ts', languageId: 'typescript', isDirty: true, selection: { startLine: 2, endLine: 4 } },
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
})

test('code_server_context renders a state with no active editor', async () => {
  const manager = fakeManager({ state: { active: null, editors: [] } })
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
