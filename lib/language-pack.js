import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function isValidLocalization(localization) {
  if (typeof localization.languageId !== 'string') return false
  if (!Array.isArray(localization.translations) || localization.translations.length === 0) return false
  if (!localization.translations.every(entry => typeof entry?.id === 'string' && typeof entry?.path === 'string')) return false
  return true
}

export function buildLanguagePacks(extensionsRoot) {
  const installed = JSON.parse(readFileSync(path.join(extensionsRoot, 'extensions.json'), 'utf8'))
  const languagePacks = {}
  for (const extension of installed) {
    if (!extension.relativeLocation) continue
    const extensionDir = path.join(extensionsRoot, extension.relativeLocation)
    const manifest = JSON.parse(readFileSync(path.join(extensionDir, 'package.json'), 'utf8'))
    for (const localization of manifest.contributes?.localizations ?? []) {
      if (!isValidLocalization(localization)) continue
      const pack = (languagePacks[localization.languageId] ??= {
        hash: '',
        extensions: [],
        translations: {},
        label: localization.localizedLanguageName ?? localization.languageName,
      })
      pack.extensions.push({
        extensionIdentifier: {
          id: extension.identifier.id,
          uuid: extension.identifier.uuid,
        },
        version: manifest.version,
      })
      for (const translation of localization.translations) {
        pack.translations[translation.id] = path.join(extensionDir, translation.path)
      }
    }
  }
  for (const pack of Object.values(languagePacks)) {
    const hash = createHash('md5')
    for (const extension of pack.extensions) {
      hash.update(extension.extensionIdentifier.uuid || extension.extensionIdentifier.id).update(extension.version)
    }
    pack.hash = hash.digest('hex')
  }
  return languagePacks
}

/**
 * code-server's CLI installs a language pack into extensions/ but does not
 * register it in <user-data>/languagepacks.json, so the UI stays English.
 * Build the same registry VS Code's LanguagePackService creates.
 */
export function ensureLanguagePackRegistered(userDataDir, extensionsDir, language = 'zh-cn') {
  const packs = buildLanguagePacks(extensionsDir)
  const pack = packs[language]
  if (pack === undefined || pack.translations.vscode === undefined || !existsSync(pack.translations.vscode)) return false
  writeFileSync(path.join(userDataDir, 'languagepacks.json'), `${JSON.stringify(packs)}\n`)
  return true
}
