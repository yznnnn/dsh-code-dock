import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_EXTENSIONS, missingDefaultExtensions } from '../lib/default-extensions.js'

test('detects which default code-server extensions are missing', () => {
  assert.deepEqual(missingDefaultExtensions([]).map(extension => extension.id), DEFAULT_EXTENSIONS.map(extension => extension.id))
  assert.deepEqual(
    missingDefaultExtensions(['ms-ceintl.vscode-language-pack-zh-hans-1.148.0']).map(extension => extension.id),
    ['mhutchie.git-graph@1.30.0'],
  )
  assert.deepEqual(missingDefaultExtensions([
    'ms-ceintl.vscode-language-pack-zh-hans-1.148.0',
    'mhutchie.git-graph-1.30.0',
  ]), [])
})
