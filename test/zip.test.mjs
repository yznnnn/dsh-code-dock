import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildZip, createVsixFromDirectory } from '../lib/vsix.js'

function readZip(buffer) {
  let end = -1
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break }
  }
  assert.notEqual(end, -1, 'end of central directory')
  const count = buffer.readUInt16LE(end + 10)
  let cursor = buffer.readUInt32LE(end + 16)
  const entries = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50)
    const size = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.slice(cursor + 46, cursor + 46 + nameLength).toString('utf8')
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    entries.set(name, buffer.slice(dataOffset, dataOffset + size).toString('utf8'))
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

test('builds a readable store-only ZIP', () => {
  const zip = buildZip([
    { name: 'extension/package.json', data: '{"name":"demo"}' },
    { name: 'extension/extension.js', data: 'console.log("hi")' },
  ])
  const entries = readZip(zip)
  assert.equal(entries.size, 2)
  assert.equal(entries.get('extension/package.json'), '{"name":"demo"}')
  assert.equal(entries.get('extension/extension.js'), 'console.log("hi")')
})

test('creates a VSIX-shaped archive from the extension directory', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-vsix-'))
  const ext = path.join(dir, 'extension')
  mkdirSync(ext, { recursive: true })
  writeFileSync(path.join(ext, 'package.json'), '{"name":"dsh-code-bridge"}')
  writeFileSync(path.join(ext, 'extension.js'), 'module.exports = {}')
  try {
    const out = path.join(dir, 'bridge.vsix')
    createVsixFromDirectory(ext, out)
    const entries = readZip(readFileSync(out))
    assert.deepEqual([...entries.keys()].sort(), [
      'extension/extension.js',
      'extension/package.json',
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
