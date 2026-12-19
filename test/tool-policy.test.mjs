import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CODE_SERVER_READ_ONLY_TOOLS,
  approvalAsk,
  enabledToolNames,
  registerToolPolicy,
} from '../lib/tool-policy.js'

test('read-only tools never ask for approval', () => {
  for (const name of CODE_SERVER_READ_ONLY_TOOLS) {
    assert.equal(approvalAsk({ name, arguments: {} }), undefined, name)
  }
  assert.equal(approvalAsk({ name: 'code_server_terminal', arguments: { action: 'list' } }), undefined)
  assert.equal(approvalAsk({ name: 'code_server_terminal', arguments: { action: 'stop', id: 't1' } }), undefined)
})

test('file edits and terminal runs ask with a concrete reason', () => {
  const terminal = approvalAsk({ name: 'code_server_terminal', arguments: { action: 'run', command: 'npm run dev' } })
  assert.equal(terminal.kind, 'ask')
  assert.match(terminal.reason, /npm run dev/)
  assert.match(terminal.reason, /outside the DSH tool sandbox/)
  assert.ok(terminal.displayReason.zh)
  const rename = approvalAsk({ name: 'code_server_rename', arguments: { path: 'src/a.ts', newName: 'bar' } })
  assert.equal(rename.kind, 'ask')
  assert.match(rename.reason, /src\/a\.ts/)
  assert.match(rename.reason, /bar/)
})

test('high-impact tools are opt-in and denied before prompting for a foreign session', async () => {
  assert.deepEqual(enabledToolNames(), CODE_SERVER_READ_ONLY_TOOLS)
  assert.equal(enabledToolNames({ allowFileEdits: true, allowTerminal: true }).length, 9)
  let listener
  registerToolPolicy({
    on(name, fn) {
      assert.equal(name, 'tools/pre-execute')
      listener = fn
      return () => {}
    },
  }, {
    canUse() { throw new Error('Code Server belongs to another DSH session') },
  })
  const decision = await listener(
    { name: 'code_server_format', arguments: { path: 'a.ts' } },
    () => Promise.resolve({ kind: 'allow' }),
  )
  assert.deepEqual(decision, { kind: 'deny', reason: 'Code Server belongs to another DSH session' })
})
