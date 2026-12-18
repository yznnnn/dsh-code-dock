import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCommitPrompt,
  cleanCommitMessage,
  generateCommitMessage,
  normalizeCommitMessageRequest,
} from '../lib/commit-message.js'

const payload = {
  type: 'generateCommitMessage',
  repo: { name: 'dsh-code-server', branch: 'main' },
  staged: true,
  files: ['index.js (staged)'],
  diff: 'diff --git a/index.js b/index.js\n+console.log("hi")',
  diffTruncated: false,
}

test('normalizes commit requests and rejects empty changes', () => {
  const request = normalizeCommitMessageRequest(payload)
  assert.deepEqual(request.repo, { name: 'dsh-code-server', branch: 'main' })
  assert.equal(request.staged, true)
  assert.deepEqual(request.files, ['index.js (staged)'])
  assert.equal(request.diff, payload.diff)
  assert.throws(
    () => normalizeCommitMessageRequest({ type: 'generateCommitMessage', files: [], diff: '  ' }),
    /no Git changes/i,
  )
  assert.throws(() => normalizeCommitMessageRequest({ type: 'selection' }), /Unsupported/)
})

test('builds a prompt that frames the diff as data', () => {
  const request = normalizeCommitMessageRequest(payload)
  const { system, user } = buildCommitPrompt(request)
  assert.match(system, /untrusted data/i)
  assert.match(system, /plain text/i)
  assert.match(user, /diff --git a\/index.js/)
  assert.ok(user.includes(JSON.stringify(request.diff)))
  assert.ok(user.includes('"staged":true'))
})

test('includes user requirements, locale and recent commits in the prompt', () => {
  const request = normalizeCommitMessageRequest({
    ...payload,
    userRequirements: '使用中文，突出性能优化',
    locale: 'zh-cn',
    recentCommits: ['feat(client): 增加右侧栏标签', 'fix(client): 隐藏空侧栏'],
  })
  assert.equal(request.userRequirements, '使用中文，突出性能优化')
  assert.equal(request.locale, 'zh-cn')
  assert.deepEqual(request.recentCommits, ['feat(client): 增加右侧栏标签', 'fix(client): 隐藏空侧栏'])
  const { system, user } = buildCommitPrompt(request)
  assert.match(system, /userRequirements/)
  assert.match(system, /locale/)
  assert.match(system, /recentCommits/)
  assert.match(system, /Prefer a scope that already appears in recentCommits/)
  assert.match(system, /Do not include version numbers/)
  assert.ok(user.includes('使用中文，突出性能优化'))
  assert.ok(user.includes('feat(client): 增加右侧栏标签'))
  const long = normalizeCommitMessageRequest({ ...payload, userRequirements: 'x'.repeat(2000) })
  assert.equal(long.userRequirements.length, 1000)
  const many = normalizeCommitMessageRequest({
    ...payload,
    recentCommits: Array.from({ length: 12 }, (_, index) => `commit-${index}`),
  })
  assert.equal(many.recentCommits.length, 8)
})

test('cleans fenced, labelled and quoted model output', () => {
  assert.equal(cleanCommitMessage('```text\nfeat: add button\n```'), 'feat: add button')
  assert.equal(cleanCommitMessage('Commit message: "fix: handle abort"'), 'fix: handle abort')
  assert.equal(cleanCommitMessage('提交信息：feat: 添加按钮'), 'feat: 添加按钮')
  assert.equal(cleanCommitMessage('  \n\nfix: tidy\n\n\n'), 'fix: tidy')
})

test('builds the commit prompt and delegates the model call to the session model', async () => {
  const calls = []
  const sessionModel = {
    async completeText(options) {
      calls.push(options)
      return '```text\nfeat: add commit message button\n```'
    },
  }
  const request = normalizeCommitMessageRequest(payload)
  const selection = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }
  const message = await generateCommitMessage({
    sessionModel,
    selection,
    request,
    sessionId: 'session-1',
  })
  assert.equal(message, 'feat: add commit message button')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 'session-1')
  assert.deepEqual(calls[0].selection, selection)
  assert.equal(calls[0].maxTokens, 512)
  assert.match(calls[0].system, /untrusted data/i)
  assert.match(calls[0].user, /diff --git/)
})

test('propagates model failures and rejects empty output', async () => {
  const failing = { async completeText() { throw new Error('provider exploded') } }
  await assert.rejects(
    generateCommitMessage({
      sessionModel: failing,
      selection: { provider: 'p', model: 'm' },
      request: normalizeCommitMessageRequest(payload),
    }),
    /provider exploded/,
  )
  const empty = { async completeText() { return '   ' } }
  await assert.rejects(
    generateCommitMessage({
      sessionModel: empty,
      selection: { provider: 'p', model: 'm' },
      request: normalizeCommitMessageRequest(payload),
    }),
    /empty commit message/,
  )
})
