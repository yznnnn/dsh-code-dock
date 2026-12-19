import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

import protocol from '../extension/shared/protocol.cjs'
import * as commitMessage from '../lib/commit-message.js'
import { DRAG_BRIDGE_SCRIPT } from '../lib/gateway/drag-bridge.js'

const require = createRequire(import.meta.url)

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

test('the VSIX requires the exact same protocol module the Host imports', () => {
  assert.equal(require('../extension/shared/protocol.cjs'), protocol)
  assert.equal(protocol.API_PREFIX, '/api/dsh-code-server')
})

test('extension and host limits come from the shared contract', () => {
  const git = require('../extension/git.js')
  assert.equal(git.MAX_DIFF_CHARS, protocol.LIMITS.maxDiffCharsExtension)
  assert.equal(git.MAX_FILES, protocol.LIMITS.maxFiles)
  assert.equal(git.MAX_REQUIREMENTS_CHARS, protocol.LIMITS.maxRequirementsChars)
  assert.equal(git.MAX_RECENT_COMMITS, protocol.LIMITS.maxRecentCommits)
  assert.equal(commitMessage.MAX_DIFF_CHARS, protocol.LIMITS.maxDiffChars)
  assert.equal(commitMessage.MAX_FILES, protocol.LIMITS.maxFiles)
  assert.equal(commitMessage.MAX_REQUIREMENTS_CHARS, protocol.LIMITS.maxRequirementsChars)
  assert.equal(commitMessage.MAX_RECENT_COMMITS, protocol.LIMITS.maxRecentCommits)
  assert.equal(commitMessage.MAX_OUTPUT_TOKENS, protocol.LIMITS.maxOutputTokens)
  assert.equal(commitMessage.MAX_MESSAGE_CHARS, protocol.LIMITS.maxMessageChars)
  assert.ok(protocol.LIMITS.maxDiffChars >= protocol.LIMITS.maxDiffCharsExtension)
})

test('browser client literals match the shared protocol', () => {
  const client = loadClient()
  assert.equal(client.wire.api, protocol.API_PREFIX)
  assert.deepEqual(Array.from(client.wire.dragTypes), Array.from(protocol.DRAG_TYPES))
  assert.equal(client.wire.dragMessageMark, protocol.DRAG_MESSAGE_MARK)
  assert.equal(client.wire.dragMessageField, protocol.DRAG_MESSAGE_FIELD)
  assert.deepEqual({ ...client.wire.dragPayloadFields }, { ...protocol.DRAG_PAYLOAD_FIELDS })
})

test('protocol validation errors carry an HTTP status', () => {
  assert.throws(
    () => protocol.normalizeSelection({ type: 'other' }),
    error => error.status === 400 && /Unsupported bridge event/.test(error.message),
  )
  assert.throws(
    () => protocol.normalizeSelection({ type: 'selection', absolutePath: '', startLine: 1, endLine: 1 }),
    error => error.status === 400 && /file path/.test(error.message),
  )
  assert.throws(
    () => protocol.normalizeCommitMessageRequest({ type: 'generateCommitMessage', files: [], diff: '' }),
    error => error.status === 400 && /no Git changes/i.test(error.message),
  )
})

test('normalizes open-at requests', () => {
  assert.deepEqual(protocol.normalizeOpenAtRequest({ path: '/work/a.ts', line: 5 }), {
    path: '/work/a.ts',
    line: 5,
    endLine: 5,
  })
  assert.deepEqual(protocol.normalizeOpenAtRequest({ path: '/work/a.ts', line: 5, endLine: 9 }), {
    path: '/work/a.ts',
    line: 5,
    endLine: 9,
  })
  assert.throws(
    () => protocol.normalizeOpenAtRequest({ path: '' }),
    error => error.status === 400 && /file path/.test(error.message),
  )
})

test('the injected drag bridge script is generated from the shared protocol', () => {
  assert.doesNotThrow(() => new Function(DRAG_BRIDGE_SCRIPT))
  assert.ok(DRAG_BRIDGE_SCRIPT.includes(JSON.stringify(protocol.DRAG_MESSAGE_MARK)))
  assert.ok(DRAG_BRIDGE_SCRIPT.includes(JSON.stringify(protocol.DRAG_MESSAGE_FIELD)))
  for (const type of protocol.DRAG_TYPES) assert.ok(DRAG_BRIDGE_SCRIPT.includes(JSON.stringify(type)))
  for (const field of Object.values(protocol.DRAG_PAYLOAD_FIELDS)) assert.ok(DRAG_BRIDGE_SCRIPT.includes(JSON.stringify(field)))
  assert.match(DRAG_BRIDGE_SCRIPT, /addEventListener\('dragstart'/)
  assert.match(DRAG_BRIDGE_SCRIPT, /addEventListener\('dragend'/)
})

test('the unified request table covers both directions and their kinds', () => {
  assert.deepEqual(protocol.REQUEST_TYPES.open, { direction: 'host-to-extension', kind: 'command' })
  assert.deepEqual(protocol.REQUEST_TYPES.diff, { direction: 'host-to-extension', kind: 'command' })
  assert.deepEqual(protocol.REQUEST_TYPES.state, { direction: 'host-to-extension', kind: 'query' })
  assert.deepEqual(protocol.REQUEST_TYPES.definition, { direction: 'host-to-extension', kind: 'query' })
  assert.deepEqual(protocol.REQUEST_TYPES.references, { direction: 'host-to-extension', kind: 'query' })
  assert.deepEqual(protocol.REQUEST_TYPES.documentSymbol, { direction: 'host-to-extension', kind: 'query' })
  assert.equal(protocol.REQUEST_TYPES.terminalRun.kind, 'command')
  assert.equal(protocol.REQUEST_TYPES.terminalList.kind, 'query')
  assert.equal(protocol.REQUEST_TYPES.terminalRead.kind, 'query')
  assert.equal(protocol.REQUEST_TYPES.terminalStop.kind, 'command')
  assert.equal(protocol.REQUEST_TYPES.format.kind, 'command')
  assert.equal(protocol.REQUEST_TYPES.rename.kind, 'command')
  assert.equal(protocol.REQUEST_TYPES.organizeImports.kind, 'command')
  for (const type of ['terminalRun', 'terminalList', 'terminalRead', 'terminalStop', 'format', 'rename', 'organizeImports']) {
    assert.equal(protocol.REQUEST_TYPES[type].direction, 'host-to-extension', type)
  }
  assert.deepEqual(protocol.REQUEST_TYPES.selection, { direction: 'extension-to-host', kind: 'notify' })
  assert.deepEqual(protocol.REQUEST_TYPES.generateCommitMessage, { direction: 'extension-to-host', kind: 'query' })
  assert.deepEqual(protocol.REQUEST_TYPES.followState, { direction: 'extension-to-host', kind: 'query' })
  assert.deepEqual(protocol.REQUEST_TYPES.setFollow, { direction: 'extension-to-host', kind: 'command' })
  assert.equal(protocol.requestSpec('state').kind, 'query')
  assert.equal(protocol.requestSpec('nope'), undefined)
  assert.equal(protocol.requestSpec(undefined), undefined)
})

test('normalizes follow-agent bridge requests', () => {
  assert.deepEqual(protocol.normalizeFollowStateRequest({ type: 'followState' }), { type: 'followState' })
  assert.deepEqual(protocol.normalizeSetFollowRequest({ type: 'setFollow', enabled: true }), { type: 'setFollow', enabled: true })
  assert.throws(
    () => protocol.normalizeSetFollowRequest({ type: 'setFollow' }),
    error => error.status === 400 && /boolean/.test(error.message),
  )
})
