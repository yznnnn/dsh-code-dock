import protocol from '../../extension/shared/protocol.cjs'

/**
 * Browser script injected into code-server's workbench page. Electron does not
 * deliver HTML5 drag events across the iframe boundary, so the script relays
 * the drag payload and pointer position to the DSH parent page.
 *
 * The drag type list, message mark/field and payload keys come from the shared
 * protocol module; the client's literal copies are locked to it by
 * test/protocol.test.mjs.
 */
export function buildDragBridgeScript() {
  return `(() => {
  if (window.__dshCodeServerDragBridge) return
  window.__dshCodeServerDragBridge = true
  const MARK = ${JSON.stringify(protocol.DRAG_MESSAGE_MARK)}
  const FIELD = ${JSON.stringify(protocol.DRAG_MESSAGE_FIELD)}
  const DRAG_TYPES = ${JSON.stringify([...protocol.DRAG_TYPES])}
  const FIELDS = ${JSON.stringify({ ...protocol.DRAG_PAYLOAD_FIELDS })}
  const post = message => {
    try { window.parent.postMessage(Object.assign({ [FIELD]: MARK }, message), '*') } catch (error) {}
  }
  const read = (transfer, type) => {
    try { return String(transfer.getData(type) || '') } catch (error) { return '' }
  }
  const isCodeDrag = transfer => {
    let types = []
    try { types = Array.from(transfer.types || []) } catch (error) {}
    return types.some(type => DRAG_TYPES.includes(String(type).toLowerCase()))
  }
  const trimEditors = text => {
    try {
      const value = JSON.parse(text)
      if (!Array.isArray(value)) return '[]'
      return JSON.stringify(value
        .map(editor => editor && typeof editor === 'object' && typeof editor.resource === 'string' ? { resource: editor.resource } : null)
        .filter(editor => editor !== null))
    } catch (error) { return '[]' }
  }
  let startSent = false
  const onDragStart = event => {
    if (startSent) return
    const transfer = event.dataTransfer
    if (!transfer || !isCodeDrag(transfer)) return
    startSent = true
    let types = []
    try { types = Array.from(transfer.types || []) } catch (error) {}
    post({
      phase: 'start',
      payload: {
        types,
        [FIELDS.codeFiles]: read(transfer, 'CodeFiles'),
        [FIELDS.resourceUrls]: read(transfer, 'ResourceURLs'),
        [FIELDS.codeEditors]: trimEditors(read(transfer, 'CodeEditors')),
        [FIELDS.uriList]: read(transfer, 'application/vnd.code.uri-list'),
      },
    })
    setTimeout(() => { startSent = false }, 0)
  }
  document.addEventListener('dragstart', onDragStart)
  window.addEventListener('dragstart', onDragStart)
  let lastOver = 0
  window.addEventListener('dragover', event => {
    const now = Date.now()
    if (now - lastOver < 100) return
    lastOver = now
    post({ phase: 'over', clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY })
  }, true)
  window.addEventListener('dragend', event => {
    post({ phase: 'end', clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY })
  }, true)
})()
`
}

export const DRAG_BRIDGE_SCRIPT = buildDragBridgeScript()
