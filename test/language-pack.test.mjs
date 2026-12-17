import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildLanguagePacks, ensureLanguagePackRegistered } from '../lib/language-pack.js'

test('builds and registers the VS Code language-pack registry for a CLI-installed pack', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-code-server-langpack-'))
  const extensions = path.join(dir, 'extensions')
  const userData = path.join(dir, 'user-data')
  const packDir = path.join(extensions, 'ms-ceintl.vscode-language-pack-zh-hans-1.148.0-universal')
  mkdirSync(path.join(packDir, 'translations'), { recursive: true })
  mkdirSync(userData, { recursive: true })
  writeFileSync(path.join(packDir, 'translations', 'main.i18n.json'), '{}')
  writeFileSync(path.join(packDir, 'package.json'), JSON.stringify({
    name: 'vscode-language-pack-zh-hans',
    publisher: 'MS-CEINTL',
    version: '1.148.0',
    contributes: {
      localizations: [{
        languageId: 'zh-cn',
        languageName: 'Chinese Simplified',
        localizedLanguageName: '中文(简体)',
        translations: [{ id: 'vscode', path: './translations/main.i18n.json' }],
      }],
    },
  }))
  writeFileSync(path.join(extensions, 'extensions.json'), JSON.stringify([{
    identifier: { id: 'ms-ceintl.vscode-language-pack-zh-hans', uuid: 'test-uuid' },
    relativeLocation: 'ms-ceintl.vscode-language-pack-zh-hans-1.148.0-universal',
  }]))
  try {
    const packs = buildLanguagePacks(extensions)
    assert.equal(packs['zh-cn'].label, '中文(简体)')
    assert.equal(packs['zh-cn'].hash, createHash('md5').update('test-uuid').update('1.148.0').digest('hex'))
    assert.equal(ensureLanguagePackRegistered(userData, extensions), true)
    const written = JSON.parse(readFileSync(path.join(userData, 'languagepacks.json'), 'utf8'))
    assert.equal(written['zh-cn'].translations.vscode, path.join(packDir, 'translations', 'main.i18n.json'))
    assert.equal(ensureLanguagePackRegistered(userData, extensions, 'en'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
