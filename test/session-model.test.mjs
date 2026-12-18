import assert from 'node:assert/strict'
import test from 'node:test'

import { createSessionModel } from '../lib/session-model.js'

const selection = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }

function modelWith(llm, current = selection) {
  const agent = { model: { current: () => current } }
  return createSessionModel({
    getAgents: () => ({ get: id => id === 'session-1' ? agent : undefined }),
    getLlm: () => llm,
  })
}

test('resolves the model selected by the owning DSH session', () => {
  const sessionModel = modelWith({})
  assert.deepEqual(sessionModel.resolve('session-1'), selection)
  assert.throws(
    () => sessionModel.resolve('missing'),
    error => error.status === 409 && /no longer active/.test(error.message),
  )
  const noModel = createSessionModel({
    getAgents: () => ({ get: () => ({ model: { current: () => undefined } }) }),
    getLlm: () => ({}),
  })
  assert.throws(
    () => noModel.resolve('session-1'),
    error => error.status === 409 && /no model selected/.test(error.message),
  )
})

test('runs a text-only completion with the prepared call config', async () => {
  const calls = []
  const llm = {
    async prepareCall(config, signal) {
      calls.push({ type: 'prepare', config, signal })
      return {
        config: { ...config },
        stream(options) {
          calls.push({ type: 'stream', options })
          return (async function* () {
            yield { type: 'text-delta', index: 0, text: 'feat: ' }
            yield { type: 'text-delta', index: 0, text: 'add commit message button' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
  const sessionModel = modelWith(llm)
  const text = await sessionModel.completeText({
    sessionId: 'session-1',
    selection,
    system: 'SYS',
    user: 'USER',
    maxTokens: 512,
  })
  assert.equal(text, 'feat: add commit message button')
  assert.equal(calls[0].type, 'prepare')
  assert.equal(calls[0].config.provider, 'deepseek')
  assert.equal(calls[0].config.model, 'deepseek-chat')
  assert.equal(calls[0].config.reasoningEffort, 'high')
  assert.equal(calls[0].config.maxTokens, 512)
  assert.ok(calls[0].signal instanceof AbortSignal)
  assert.equal(calls[1].type, 'stream')
  assert.equal(calls[1].options.sessionId, 'session-1')
  assert.equal(calls[1].options.system, 'SYS')
  assert.equal(calls[1].options.messages[0].content[0].type, 'text')
  assert.equal(calls[1].options.messages[0].content[0].text, 'USER')
  assert.ok(calls[1].options.signal instanceof AbortSignal)
})

test('falls back to llm.stream when prepareCall is unavailable', async () => {
  const seen = []
  const llm = {
    stream(options) {
      seen.push(options)
      return (async function* () {
        yield { type: 'text-delta', text: 'plain' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const sessionModel = modelWith(llm)
  const text = await sessionModel.completeText({ sessionId: 'session-1', selection, system: 'S', user: 'U' })
  assert.equal(text, 'plain')
  assert.equal(seen[0].provider, 'deepseek')
  assert.equal(seen[0].maxTokens, undefined)
})

test('surfaces a model failure finish and rejects tool calls', async () => {
  const failing = {
    stream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider exploded', code: 'TEST' } } }
      })()
    },
  }
  await assert.rejects(
    modelWith(failing).completeText({ sessionId: 'session-1', selection, system: 'S', user: 'U' }),
    error => /provider exploded/.test(error.message) && error.code === 'TEST',
  )
  const tools = {
    stream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  await assert.rejects(
    modelWith(tools).completeText({ sessionId: 'session-1', selection, system: 'S', user: 'U' }),
    /text-only completion/,
  )
})

test('reports missing LLM service as 503 and a timeout as 504', async () => {
  const unavailable = createSessionModel({
    getAgents: () => ({ get: () => ({ model: { current: () => selection } }) }),
    getLlm: () => undefined,
  })
  await assert.rejects(
    unavailable.completeText({ sessionId: 'session-1', selection, system: 'S', user: 'U' }),
    error => error.status === 503,
  )

  const hanging = {
    stream(options) {
      return (async function* () {
        await new Promise((resolve, reject) => {
          if (options.signal.aborted) return reject(new DOMException('aborted', 'AbortError'))
          options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      })()
    },
  }
  await assert.rejects(
    modelWith(hanging).completeText({ sessionId: 'session-1', selection, system: 'S', user: 'U', timeoutMs: 10 }),
    error => error.status === 504 && /timed out/.test(error.message),
  )
})

test('resolves DSH services lazily on every call', () => {
  let agents
  let llm
  const sessionModel = createSessionModel({ getAgents: () => agents, getLlm: () => llm })
  assert.throws(() => sessionModel.resolve('session-1'), error => error.status === 409)
  agents = { get: () => ({ model: { current: () => selection } }) }
  assert.deepEqual(sessionModel.resolve('session-1'), selection)
  llm = {}
  assert.ok(llm)
})
