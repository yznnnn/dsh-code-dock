export const DEFAULT_EXTENSIONS = Object.freeze([
  {
    id: 'MS-CEINTL.vscode-language-pack-zh-hans@1.148.0',
    prefix: 'ms-ceintl.vscode-language-pack-zh-hans-',
  },
  {
    id: 'mhutchie.git-graph@1.30.0',
    prefix: 'mhutchie.git-graph-',
  },
])

export function missingDefaultExtensions(installedNames) {
  const installed = installedNames.map(name => String(name).toLowerCase())
  return DEFAULT_EXTENSIONS.filter(extension => !installed.some(name => name.startsWith(extension.prefix)))
}
