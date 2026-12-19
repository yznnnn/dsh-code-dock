import assert from 'node:assert/strict'
import test from 'node:test'

import { runWatchdog, watchdogTick } from '../lib/watchdog-child.js'

test('watchdog tick reacts to the Host or code-server disappearing', () => {
  assert.equal(watchdogTick({ parentPid: 1, childPid: 2, isAlive: () => true }), 'wait')
  assert.equal(watchdogTick({ parentPid: 1, childPid: 2, isAlive: pid => pid === 2 }), 'parent-gone')
  assert.equal(watchdogTick({ parentPid: 1, childPid: 2, isAlive: pid => pid === 1 }), 'child-gone')
})

test('watchdog kills code-server when the Host disappears and exits', async () => {
  let callback
  let exited
  let cleared = 0
  const killed = []
  const alive = new Map([[1, true], [2, true]])
  const stop = runWatchdog({
    parentPid: 1,
    childPid: 2,
    isAlive: pid => alive.get(pid) === true,
    killTree: async pid => { killed.push(pid) },
    setIntervalImpl: fn => { callback = fn; return 7 },
    clearIntervalImpl: () => { cleared += 1 },
    exit: code => { exited = code },
  })
  await callback()
  assert.deepEqual(killed, [])
  assert.equal(exited, undefined)
  alive.set(1, false)
  await callback()
  assert.deepEqual(killed, [2])
  assert.equal(exited, 0)
  assert.equal(cleared, 1)
  stop()
  assert.equal(cleared, 2)
})
