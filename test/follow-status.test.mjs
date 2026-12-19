import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { followStatusView } = require('../extension/follow-status.js')

test('follow-agent status bar reflects enabled, disabled and unavailable states', () => {
  assert.match(followStatusView(true).text, /\$\(eye\).*跟随 DSH 修改/)
  assert.match(followStatusView(true).tooltip, /已开启/)
  assert.match(followStatusView(false).text, /\$\(eye-closed\).*跟随 DSH 修改/)
  assert.match(followStatusView(false).tooltip, /已关闭/)
  const unavailable = followStatusView(false, 'offline')
  assert.match(unavailable.text, /\$\(warning\)/)
  assert.match(unavailable.tooltip, /offline/)
})
