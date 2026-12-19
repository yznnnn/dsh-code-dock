const path = require('node:path')

function isWithin(root, file) {
  if (typeof root !== 'string' || root === '' || typeof file !== 'string' || file === '') return false
  const fold = value => process.platform === 'win32' ? value.toLowerCase() : value
  const relative = path.relative(fold(root), fold(file))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function isWithinWorkspaceFolders(folders, file) {
  return Array.isArray(folders) && folders.some(folder => isWithin(folder, file))
}

module.exports = { isWithin, isWithinWorkspaceFolders }
