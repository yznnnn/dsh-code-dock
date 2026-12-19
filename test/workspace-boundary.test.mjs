import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { isWithin, isWithinWorkspaceFolders } = require('../extension/workspace-boundary.js')

test('VSIX workspace boundary is case-insensitive and rejects sibling prefixes', () => {
  if (process.platform === 'win32') assert.equal(isWithin('C:\\Work', 'c:\\work\\src\\a.ts'), true)
  else assert.equal(isWithin('/Work', '/work/src/a.ts'), false)
  assert.equal(isWithin('/work', '/work/src/a.ts'), true)
  assert.equal(isWithin('/work', '/work'), false)
  assert.equal(isWithin('/work', '/work-other/a.ts'), false)
  assert.equal(isWithin('/work', '/outside/a.ts'), false)
  assert.equal(isWithinWorkspaceFolders(['/work-a', '/work-b'], '/work-b/a.ts'), true)
  assert.equal(isWithinWorkspaceFolders([], '/work/a.ts'), false)
})
