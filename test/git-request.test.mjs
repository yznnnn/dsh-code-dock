import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import gitRequest from '../extension/git.js'

const { MAX_DIFF_CHARS, buildCommitMessageRequest } = gitRequest
const root = path.resolve('project')
const uri = fsPath => ({ fsPath })

test('uses staged changes when they exist', async () => {
  const diffCalls = []
  const repo = {
    rootUri: uri(root),
    inputBox: { value: '' },
    state: {
      HEAD: { name: 'main' },
      indexChanges: [{ uri: uri(path.join(root, 'src', 'a.js')) }],
      workingTreeChanges: [{ uri: uri(path.join(root, 'src', 'b.js')) }],
      untrackedChanges: [],
    },
    async diff(cached) {
      diffCalls.push(cached)
      return 'STAGED DIFF'
    },
  }
  const request = await buildCommitMessageRequest(repo, '使用中文，不超过 50 字', 'zh-cn')
  assert.equal(request.type, 'generateCommitMessage')
  assert.equal(request.staged, true)
  assert.deepEqual(request.files, ['src/a.js (staged)'])
  assert.deepEqual(diffCalls, [true])
  assert.equal(request.repo.branch, 'main')
  assert.equal(request.repo.name, 'project')
  assert.equal(request.diff, 'STAGED DIFF')
  assert.equal(request.userRequirements, '使用中文，不超过 50 字')
  assert.equal(request.locale, 'zh-cn')
  assert.ok(Array.isArray(request.recentCommits))
})

test('falls back to unstaged and untracked changes when nothing is staged', async () => {
  const diffCalls = []
  const repo = {
    rootUri: uri(root),
    state: {
      HEAD: { commit: 'abcdef0123456789' },
      indexChanges: [],
      workingTreeChanges: [{ uri: uri(path.join(root, 'src', 'b.js')) }],
      untrackedChanges: [{ uri: uri(path.join(root, 'docs', 'new.md')) }],
    },
    async diff(cached) {
      diffCalls.push(cached)
      return 'WORKTREE DIFF'
    },
  }
  const request = await buildCommitMessageRequest(repo)
  assert.equal(request.staged, false)
  assert.deepEqual(request.files, ['src/b.js (unstaged)', 'docs/new.md (untracked)'])
  assert.deepEqual(diffCalls, [false])
  assert.equal(request.repo.branch, 'detached@abcdef0')
  assert.equal(request.diff, 'WORKTREE DIFF')
})

test('returns undefined when there are no changes and truncates long diffs', async () => {
  const empty = {
    rootUri: uri(root),
    state: { HEAD: { name: 'main' }, indexChanges: [], workingTreeChanges: [], untrackedChanges: [] },
    async diff() { throw new Error('should not be called') },
  }
  assert.equal(await buildCommitMessageRequest(empty), undefined)

  const huge = {
    rootUri: uri(root),
    state: {
      HEAD: { name: 'main' },
      indexChanges: [{ uri: uri(path.join(root, 'big.txt')) }],
      workingTreeChanges: [],
      untrackedChanges: [],
    },
    async diff() { return 'x'.repeat(MAX_DIFF_CHARS + 10) },
  }
  const request = await buildCommitMessageRequest(huge)
  assert.equal(request.diff.length, MAX_DIFF_CHARS)
  assert.equal(request.diffTruncated, true)
})
