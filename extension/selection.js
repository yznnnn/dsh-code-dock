const { MESSAGE_TYPES } = require('./shared/protocol.cjs')

/**
 * Build the bridge payload for the active editor selection.
 *
 * Only the absolute file path and 1-based line range are sent; the agent
 * reads the file itself, so the selected text is not included.
 */
function selectionPayload(editor, currentLineOnly = false) {
  const document = editor.document
  const selection = editor.selection
  const empty = selection.isEmpty || currentLineOnly
  let startLine = empty ? selection.active.line : selection.start.line
  let endLine = empty ? selection.active.line : selection.end.line
  if (!empty && endLine > startLine && selection.end.character === 0) endLine -= 1
  if (endLine < startLine) endLine = startLine
  const text = empty ? document.lineAt(startLine).text : document.getText(selection)
  if (text === '') return undefined
  return {
    type: MESSAGE_TYPES.selection,
    absolutePath: document.uri.fsPath,
    startLine: startLine + 1,
    endLine: endLine + 1,
  }
}

module.exports = { selectionPayload }
