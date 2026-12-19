window.__ModuleLoader__.load({
  id: '@local/dsh-code-server',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PACKAGE = '@local/dsh-code-server'
    const TAB_ID = `${PACKAGE}/code-server`
    const KIND = 'code-server'
    const SELECTION_SOURCE = 'code-server-selection'
    const CODE_DRAG_TYPES = ['codefiles', 'codeeditors', 'resourceurls', 'application/vnd.code.uri-list']
    // Mirrors extension/shared/protocol.cjs; locked by test/protocol.test.mjs.
    const DRAG_MESSAGE_MARK = 'dsh-code-server-drag'
    const DRAG_MESSAGE_FIELD = 'dshCodeServerDrag'
    const DRAG_PAYLOAD_FIELDS = {
      codeFiles: 'codeFiles',
      codeEditors: 'codeEditors',
      resourceUrls: 'resourceUrls',
      uriList: 'uriList',
    }
    const API = '/api/dsh-code-server'
    const CLIENT_ID = `cs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const LOCALE_NAMESPACE = 'dshCodeDock'
    const GUIDE_COPY = {
      en: {
        title: 'Code Server',
        description: 'Run code-server and send selections to your draft.',
        openInCodeServer: 'Open in Code Server',
        openInCodeServerFailed: 'Could not open the file in Code Server',
      },
      zh: {
        title: 'Code Server',
        description: '运行 code-server，将编辑器选区插入草稿。',
        openInCodeServer: '在 Code Server 中打开',
        openInCodeServerFailed: '无法在 Code Server 中打开该文件',
      },
    }

    // Keep the guide-entry artwork in sync with icon.svg.
    function CodeDockGuideIcon({ size = 26, className }) {
      return h('svg', {
        width: size,
        height: size,
        className,
        viewBox: '0 0 36 36',
        fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg',
        'aria-hidden': 'true',
      },
      h('path', {
        d: 'M12.1 11.9 6.3 18l5.8 6.1M21.2 10.4 15.1 25.6M23.9 11.9 29.7 18l-5.8 6.1',
        stroke: '#679EFE',
        strokeWidth: 2.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function request(path, init) {
      return fetch(`${API}${path}`, init).then(async response => {
        let data = null
        try { data = await response.json() } catch { /* non-json */ }
        if (!response.ok || data?.ok === false) {
          const error = new Error(data?.error || `HTTP ${response.status}`)
          error.status = response.status
          error.data = data
          if (typeof data?.code === 'string') error.code = data.code
          throw error
        }
        return data
      })
    }

    function lineRange(event) {
      return event.startLine === event.endLine ? `${event.startLine}` : `${event.startLine}-${event.endLine}`
    }

    function selectionPath(event) {
      return event.absolutePath || event.relativePath || 'selection'
    }

    function pathTail(path) {
      const trimmed = String(path).replace(/[\\/]+$/, '')
      const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
      return trimmed.slice(cut + 1) || trimmed
    }

    function referenceText(event) {
      return `\`${selectionPath(event)}:${lineRange(event)}\``
    }

    function markdownFor(event) {
      return `${referenceText(event)}\n`
    }

    function selectionReference(event) {
      const text = referenceText(event)
      return {
        source: SELECTION_SOURCE,
        ref: text,
        label: `${pathTail(selectionPath(event))} ${lineRange(event)}`,
        appearance: 'file',
        clipboardText: text,
      }
    }

    function insertSelection(inputActions, event, sessionInput) {
      if (event === null || typeof event !== 'object') return false
      if (sessionInput !== undefined && typeof sessionInput.addReferences === 'function') {
        try {
          if (typeof sessionInput.canInsertReferences === 'function' && sessionInput.canInsertReferences() !== true) return false
          return sessionInput.addReferences([selectionReference(event)]) === true
        } catch { return false }
      }
      if (inputActions === undefined) return false
      const reference = markdownFor(event)
      try {
        if (typeof inputActions.captureInsertion === 'function' && typeof inputActions.insertText === 'function') {
          const span = inputActions.captureInsertion()
          return inputActions.insertText(reference, span) === true
        }
        if (typeof inputActions.insertQuote === 'function') {
          return inputActions.insertQuote(reference) === true
        }
      } catch { /* fall through */ }
      return false
    }

    let hostContext
    let selectionSourceRegistered = false

    function sessionInputFor(sessionId) {
      if (!selectionSourceRegistered || hostContext === undefined || sessionId === undefined) return undefined
      try {
        const sessions = hostContext.get('sessions')
        const conversation = hostContext.get('conversation')
        const binding = sessions?.binding?.(sessionId)
        if (binding === undefined || typeof conversation?.input?.for !== 'function') return undefined
        return conversation.input.for(binding.ctx)
      } catch { return undefined }
    }

    function fileAddressFor(sessionId, path) {
      const encode = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
      const normalized = String(path).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      return `dsh-resource://file/session/${encode(sessionId)}/${normalized.split('/').map(encode).join('/')}`
    }

    function pathFromReference(ref) {
      let text = String(ref)
      if (text.startsWith('`') && text.endsWith('`')) text = text.slice(1, -1)
      const match = /^(.*):\d+(?:-\d+)?$/.exec(text)
      return match === null ? text : match[1]
    }

    function openSelectionReference(session, reference) {
      if (reference?.appearance !== 'file') return false
      try {
        const sidebar = hostContext?.get('sidebarRight')
        if (typeof sidebar?.openResource !== 'function') return false
        const path = pathFromReference(reference.ref)
        if (path === '') return false
        sidebar.openResource(fileAddressFor(session.sessionId, path))
        return true
      } catch { return false }
    }

    function wait(ms) {
      return new Promise(resolve => setTimeout(resolve, ms))
    }

    /**
     * Open one file at a line in code-server: reveal the Code Server tab of
     * the clicked Session (which starts code-server if needed), wait for that
     * Session's instance to be ready, then ask the Host to call the
     * extension's control server.
     */
    async function openInCodeServer(target) {
      const sessionId = target?.sessionId
      const filePath = typeof target?.path === 'string' ? target.path : ''
      if (filePath === '') throw new Error('No file path')
      const line = typeof target?.line === 'number' && Number.isFinite(target.line) && target.line >= 1
        ? Math.floor(target.line)
        : undefined
      const sidebar = hostContext?.get('sidebarRight')
      if (typeof sidebar?.openTabIn === 'function') sidebar.openTabIn(sessionId, KIND)
      else if (typeof sidebar?.openTab === 'function') sidebar.openTab(KIND)

      const deadline = Date.now() + 30_000
      let status
      for (;;) {
        try { status = await request('/status') } catch { status = undefined }
        if (status?.phase === 'running' && (sessionId === undefined || status?.owner?.sessionId === sessionId)) break
        if (Date.now() >= deadline) break
        await wait(400)
      }
      if (status?.phase !== 'running') throw new Error('Code Server is not running')
      await request('/open-at', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, path: filePath, ...(line === undefined ? {} : { line }) }),
      })
    }

    function pathKey(path) {
      const normalized = String(path).replace(/\\/g, '/').replace(/\/+$/, '')
      return /^[A-Za-z]:/.test(normalized) ? normalized.toLowerCase() : normalized
    }

    function fileUriToPath(uri) {
      if (typeof uri !== 'string') return undefined
      const remote = uri.startsWith('vscode-remote:')
      if (!remote && !uri.startsWith('file:')) return undefined
      let rest = uri.slice(remote ? 'vscode-remote:'.length : 5).split(/[?#]/)[0]
      if (rest.startsWith('//')) {
        rest = rest.slice(2)
        const slash = rest.indexOf('/')
        const host = slash < 0 ? rest : rest.slice(0, slash)
        rest = slash < 0 ? '' : rest.slice(slash)
        if (!remote && host !== '' && host.toLowerCase() !== 'localhost') {
          try { return decodeURIComponent(`//${host}${rest}`) } catch { return undefined }
        }
      }
      try {
        const decoded = decodeURIComponent(rest)
        return /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded
      } catch { return undefined }
    }

    function parseJsonList(text) {
      if (text === '') return []
      try {
        const value = JSON.parse(text)
        return Array.isArray(value) ? value : []
      } catch { return [] }
    }

    function parseUriList(text) {
      return String(text).split(/\r?\n/).map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
    }

    function fileMentionFor(path, kind) {
      let value = String(path)
      if (kind === 'directory') value = `${value.replace(/[\\/]+$/, '')}/`
      if (/[\u0000-\u001f\u007f-\u009f"]/u.test(value)) return undefined
      return /\s/u.test(value) ? `@"${value}"` : `@${value}`
    }

    function dragReferencesFor(transfer) {
      if (transfer === null || transfer === undefined) return []
      let types
      try { types = Array.from(transfer.types ?? [], type => String(type).toLowerCase()) } catch { return [] }
      if (!types.some(type => CODE_DRAG_TYPES.includes(type))) return []
      const read = name => {
        try { return String(transfer.getData(name) ?? '') } catch { return '' }
      }
      const codeFiles = parseJsonList(read('codefiles')).filter(value => typeof value === 'string' && value !== '')
      const fileHints = []
      const addHint = path => { if (typeof path === 'string' && path !== '') fileHints.push(path) }
      for (const uri of parseJsonList(read('resourceurls'))) addHint(fileUriToPath(uri))
      for (const editor of parseJsonList(read('codeeditors'))) {
        if (editor !== null && typeof editor === 'object') addHint(fileUriToPath(editor.resource))
      }
      const fileKeys = new Set(fileHints.map(pathKey))
      const references = []
      const seen = new Set()
      const add = (path, directory) => {
        const key = pathKey(path)
        if (seen.has(key)) return
        seen.add(key)
        const mention = fileMentionFor(path, directory ? 'directory' : 'file')
        if (mention === undefined) return
        references.push({
          source: 'reference',
          ref: mention,
          label: directory ? `${pathTail(path)}/` : pathTail(path),
          appearance: directory ? 'folder' : 'file',
          clipboardText: mention,
        })
      }
      if (codeFiles.length > 0) {
        for (const path of codeFiles) add(path, !fileKeys.has(pathKey(path)))
        for (const path of fileHints) add(path, false)
      } else {
        const uriPaths = parseUriList(read('application/vnd.code.uri-list'))
          .map(fileUriToPath)
          .filter(path => typeof path === 'string' && path !== '')
        for (const path of uriPaths) add(path, !fileKeys.has(pathKey(path)))
        for (const path of fileHints) add(path, false)
      }
      return references
    }

    function dragPayloadTransfer(payload) {
      const data = payload !== null && typeof payload === 'object' ? payload : {}
      const map = {
        codefiles: data[DRAG_PAYLOAD_FIELDS.codeFiles] ?? '',
        codeeditors: data[DRAG_PAYLOAD_FIELDS.codeEditors] ?? '',
        resourceurls: data[DRAG_PAYLOAD_FIELDS.resourceUrls] ?? '',
        'application/vnd.code.uri-list': data[DRAG_PAYLOAD_FIELDS.uriList] ?? '',
      }
      return {
        types: Array.isArray(data.types) ? data.types : [],
        getData(type) { return map[String(type).toLowerCase()] ?? '' },
      }
    }

    function installComposerDrops(doc, composerCards, handleDrop) {
      const accepted = event => {
        const transfer = event.dataTransfer
        if (transfer === null || transfer === undefined) return undefined
        let types
        try { types = Array.from(transfer.types ?? [], type => String(type).toLowerCase()) } catch { return undefined }
        if (!types.some(type => CODE_DRAG_TYPES.includes(type))) return undefined
        const target = event.target
        const card = target !== null && target !== undefined && typeof target.closest === 'function'
          ? target.closest('[data-composer-card]')
          : null
        if (card === null || card === undefined) return undefined
        const sessionId = composerCards.get(card)
        return sessionId === undefined ? undefined : { transfer, sessionId }
      }
      const onDragOver = event => {
        const hit = accepted(event)
        if (hit === undefined) return
        event.preventDefault()
        if (event.dataTransfer !== null && event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'copy'
      }
      const onDrop = event => {
        const hit = accepted(event)
        if (hit === undefined) return
        event.preventDefault()
        event.stopPropagation()
        handleDrop(hit.sessionId, hit.transfer)
      }
      doc.addEventListener('dragenter', onDragOver, true)
      doc.addEventListener('dragover', onDragOver, true)
      doc.addEventListener('drop', onDrop, true)
      return () => {
        doc.removeEventListener('dragenter', onDragOver, true)
        doc.removeEventListener('dragover', onDragOver, true)
        doc.removeEventListener('drop', onDrop, true)
      }
    }

    function ComposerDropProbe(props) {
      const probe = React.useRef(null)
      React.useEffect(() => {
        const card = probe.current?.closest?.('[data-composer-card]')
        return card === null || card === undefined ? undefined : props.registerComposer(card, props.sessionId)
      }, [props.registerComposer, props.sessionId])
      return h('span', { ref: probe, hidden: true })
    }

    function createEventClient({
      clientId,
      sessionId,
      workspace,
      generation,
      fetchImpl = (...args) => fetch(...args),
      onEvent,
      onInserted,
      waitMs = 20_000,
      retryDelayMs = 1000,
      sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    }) {
      let cursor = 0
      let stopped = false
      let controller
      let running

      async function pollOnce() {
        const query = [`wait=${waitMs}`, `after=${cursor}`]
        if (clientId !== undefined) query.push(`clientId=${encodeURIComponent(clientId)}`)
        if (workspace !== undefined) query.push(`workspace=${encodeURIComponent(workspace)}`)
        if (sessionId !== undefined) query.push(`sessionId=${encodeURIComponent(sessionId)}`)
        if (Number.isInteger(generation)) query.push(`generation=${generation}`)
        const response = await fetchImpl(`${API}/events?${query.join('&')}`, { signal: controller?.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.json()
        let advanced = 0
        let blocked = false
        for (const event of data.events ?? []) {
          // A redelivered event (e.g. after a lost ack) must not be inserted twice.
          if (typeof event.seq !== 'number' || event.seq <= cursor) continue
          if (onEvent(event) !== true) {
            blocked = true
            break
          }
          cursor = event.seq
          advanced = event.seq
        }
        if (advanced > 0) {
          try {
            await fetchImpl(`${API}/ack`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ seq: cursor, clientId, sessionId, generation }),
              signal: controller?.signal,
            })
          } catch { /* ack is advisory: the next poll carries `after` */ }
          onInserted?.(cursor)
        }
        return blocked
      }

      async function run() {
        while (!stopped) {
          let wait = false
          try {
            wait = await pollOnce()
          } catch (error) {
            if (stopped || error?.name === 'AbortError') break
            wait = true
          }
          if (stopped) break
          if (wait) await sleep(retryDelayMs)
        }
      }

      return {
        pollOnce,
        start() {
          if (running !== undefined) return running
          stopped = false
          controller = new AbortController()
          running = run().finally(() => { running = undefined })
          return running
        },
        stop() {
          stopped = true
          controller?.abort()
        },
        get cursor() { return cursor },
      }
    }

    function CodeServerBody(props) {
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
      const visible = tabInfo === undefined || tabInfo.tab.visible !== false
      const useSessions = typeof props.useSessions === 'function' ? props.useSessions : () => undefined
      const session = useSessions(snapshot => snapshot?.byId?.[props.sessionId])
      const cwd = typeof session?.cwd === 'string' && session.cwd !== '' ? session.cwd : undefined
      const [status, setStatus] = React.useState({ phase: 'loading' })
      const [frameUrl, setFrameUrl] = React.useState('')
      const [generation, setGeneration] = React.useState(undefined)
      const [notice, setNotice] = React.useState('')
      const inputActions = props.inputActions
      const loadedKey = React.useRef('')

      const applyOpen = data => {
        setStatus(data)
        setGeneration(Number.isInteger(data?.generation) ? data.generation : undefined)
        setFrameUrl(typeof data.url === 'string' ? data.url : '')
      }
      const applyOpenError = error => {
        const data = error?.data
        if (error?.code === 'WORKSPACE_SWITCH_REQUIRED' || data?.code === 'WORKSPACE_SWITCH_REQUIRED') {
          setStatus({ ...data, phase: 'switch-required', requestedWorkspace: cwd })
          setFrameUrl('')
          return
        }
        setStatus({ phase: 'error', error: String(error?.message ?? error) })
      }

      React.useEffect(() => {
        let cancelled = false
        const controller = new AbortController()
        if (props.sessionId === undefined || cwd === undefined) {
          setStatus({ phase: 'waiting', error: 'Waiting for the session workspace' })
          return () => { cancelled = true; controller.abort() }
        }
        if (!visible) {
          return () => { cancelled = true; controller.abort() }
        }
        const key = `${props.sessionId ?? ''}\n${cwd ?? ''}`
        if (loadedKey.current !== key) {
          loadedKey.current = key
          setFrameUrl('')
          setGeneration(undefined)
        }
        setStatus(previous => ({ ...previous, phase: 'starting', error: undefined }))
        request('/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, cwd, clientId: CLIENT_ID }),
          signal: controller.signal,
        }).then(data => {
          if (cancelled) return
          applyOpen(data)
        }).catch(error => {
          if (cancelled || error?.name === 'AbortError') return
          applyOpenError(error)
        })
        return () => { cancelled = true; controller.abort() }
      }, [props.sessionId, cwd, visible])

      React.useEffect(() => {
        if (!visible || frameUrl === '' || inputActions === undefined) return
        let noticeTimer
        const client = createEventClient({
          clientId: CLIENT_ID,
          sessionId: props.sessionId,
          workspace: cwd,
          generation,
          onEvent: event => insertSelection(inputActions, event, sessionInputFor(props.sessionId)),
          onInserted: () => {
            setNotice('Selection inserted into the draft')
            clearTimeout(noticeTimer)
            noticeTimer = setTimeout(() => setNotice(''), 2500)
          },
        })
        client.start()
        return () => {
          client.stop()
          clearTimeout(noticeTimer)
        }
      }, [visible, frameUrl, generation, inputActions, props.sessionId, cwd])

      React.useEffect(() => {
        if (status.phase !== 'starting' || frameUrl !== '') return
        let cancelled = false
        const timer = setInterval(() => {
          request('/status').then(data => {
            if (!cancelled) setStatus(previous => previous.phase === 'starting' ? { ...previous, ...data } : previous)
          }).catch(() => {})
        }, 1000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [status.phase, frameUrl])

      const retry = () => {
        setStatus({ phase: 'starting' })
        setFrameUrl('')
        request('/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, cwd, clientId: CLIENT_ID }),
        }).then(data => {
          applyOpen(data)
        }).catch(error => {
          if (error?.name === 'AbortError') return
          applyOpenError(error)
        })
      }

      const phase = status?.phase ?? 'loading'
      const error = status?.error
      const failed = phase === 'error' || phase === 'stopped'
      const switchRequired = phase === 'switch-required'
      const switchWorkspace = () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('Switching workspace closes the current Code Server and discards its unsaved changes and terminals. Continue?')) return
        setStatus({ phase: 'starting' })
        setFrameUrl('')
        request('/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, cwd, clientId: CLIENT_ID, switchWorkspace: true }),
        }).then(applyOpen).catch(error => {
          if (error?.name === 'AbortError') return
          applyOpenError(error)
        })
      }

      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          height: '100%',
          minHeight: 0,
          background: 'var(--dsw-alias-bg-base)',
        },
      },
      notice !== '' ? h('div', { style: { padding: '4px 10px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', flex: '0 0 auto' } }, notice) : null,
      switchRequired ? h('div', { style: { padding: '12px', color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', overflow: 'auto' } },
        h('div', null, `Code Server is already open for another workspace${status?.workspace ? ` (${status.workspace})` : ''}. Switching closes its editor, unsaved buffers and terminals.`),
        h('button', { type: 'button', onClick: switchWorkspace, style: { marginTop: '8px', cursor: 'pointer' } }, 'Switch workspace')) : null,
      failed ? h('div', { style: { padding: '12px', color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', overflow: 'auto' } },
        h('div', null, error || 'code-server failed'),
        h('button', { type: 'button', onClick: retry, style: { marginTop: '8px', cursor: 'pointer' } }, 'Retry')) : null,
      frameUrl !== ''
        ? h('iframe', {
          src: frameUrl,
          title: 'Code Server',
          style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 0, background: '#fff' },
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals',
          allow: 'clipboard-read; clipboard-write; fullscreen',
        })
        : (switchRequired || failed ? null : h('div', { style: { flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dsw-alias-label-secondary)' } }, phase === 'waiting' ? 'Waiting for the session workspace…' : 'Starting code-server…')))
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'locale'],
      wire: {
        api: API,
        dragTypes: CODE_DRAG_TYPES,
        dragMessageMark: DRAG_MESSAGE_MARK,
        dragMessageField: DRAG_MESSAGE_FIELD,
        dragPayloadFields: DRAG_PAYLOAD_FIELDS,
      },
      markdownFor,
      selectionReference,
      dragReferencesFor,
      insertSelection,
      createEventClient,
      apply(ctx) {
        const slots = ctx.get('slots') ?? ctx.slots
        const tabs = ctx.get('sidebarRightTabs') ?? ctx.sidebarRightTabs
        const locale = ctx.get('locale') ?? ctx.locale
        if (slots === undefined || tabs === undefined || locale === undefined) return
        hostContext = ctx
        const t = locale.bind(LOCALE_NAMESPACE)
        ctx.effect(() => locale.register(LOCALE_NAMESPACE, GUIDE_COPY), 'code-server copy')
        ctx.effect(() => tabs.register({
          id: TAB_ID,
          kind: KIND,
          keepMounted: true,
          title: () => t('title'),
          guide: [{
            id: 'code-server',
            order: 20,
            title: () => t('title'),
            description: () => t('description'),
            icon: CodeDockGuideIcon,
          }],
        }), 'code-server tab type')
        ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
        }, CodeServerBody)), 'code-server tab body')

        const registerFileMenu = scope => {
          const contextMenus = scope.get('contextMenus')
          if (contextMenus === undefined || typeof contextMenus.register !== 'function') return
          scope.effect(() => contextMenus.register({
            id: 'code-server.open-in-code-server',
            target: 'file',
            order: 150,
            resolve: target => {
              const filePath = typeof target?.path === 'string' ? target.path : ''
              if (filePath === '') return []
              return [{
                id: 'openInCodeServer',
                label: t('openInCodeServer'),
                failureLabel: t('openInCodeServerFailed'),
                run: () => openInCodeServer(target),
              }]
            },
          }), 'code-server file context menu')
        }
        if (typeof ctx.inject === 'function') ctx.inject(['contextMenus'], registerFileMenu)
        else registerFileMenu(ctx)

        const composerCards = new Map()
        let uninstallComposerDrops
        let lastDocumentDropAt = 0
        const handleComposerDrop = (sessionId, transfer) => {
          const references = dragReferencesFor(transfer)
          if (references.length === 0) return
          const input = sessionInputFor(sessionId)
          if (input === undefined || typeof input.addReferences !== 'function') return
          try {
            if (typeof input.canInsertReferences === 'function' && input.canInsertReferences() !== true) return
            input.focus?.()
            input.addReferences(references)
            lastDocumentDropAt = Date.now()
          } catch { /* ignore */ }
        }
        const registerComposer = (card, sessionId) => {
          composerCards.set(card, sessionId)
          if (uninstallComposerDrops === undefined && typeof document !== 'undefined') {
            uninstallComposerDrops = installComposerDrops(document, composerCards, handleComposerDrop)
          }
          return () => {
            composerCards.delete(card)
            if (composerCards.size === 0 && uninstallComposerDrops !== undefined) {
              uninstallComposerDrops()
              uninstallComposerDrops = undefined
            }
          }
        }
        ctx.effect(() => () => {
          if (uninstallComposerDrops !== undefined) {
            uninstallComposerDrops()
            uninstallComposerDrops = undefined
          }
          composerCards.clear()
        }, 'code-server composer drop cleanup')
        ctx.effect(() => slots.inject('conversation.input.overlay', () => slots.register({
          name: 'conversation.input.overlay',
          id: 'code-server.drop',
          inject: () => ({ registerComposer }),
        }, ComposerDropProbe)), 'code-server composer drop probe')

        let activeDrag
        const onDragMessage = event => {
          const data = event.data
          if (data === null || typeof data !== 'object' || data[DRAG_MESSAGE_FIELD] !== DRAG_MESSAGE_MARK) return
          if (data.phase === 'start') {
            activeDrag = { source: event.source, payload: data.payload }
            return
          }
          if (data.phase === 'over') {
            if (activeDrag !== undefined) activeDrag.last = data
            return
          }
          if (data.phase !== 'end') return
          const drag = activeDrag
          activeDrag = undefined
          if (drag === undefined || Date.now() - lastDocumentDropAt < 1000) return
          try {
            const frame = Array.from(document.querySelectorAll('iframe')).find(element => element.contentWindow === event.source)
            if (frame === undefined) return
            const rect = frame.getBoundingClientRect()
            const x = rect.left + Number(data.clientX)
            const y = rect.top + Number(data.clientY)
            const target = document.elementFromPoint(x, y)
            const card = target?.closest?.('[data-composer-card]')
            const sessionId = card ? composerCards.get(card) : undefined
            if (sessionId === undefined) return
            const references = dragReferencesFor(dragPayloadTransfer(drag.payload))
            if (references.length === 0) return
            const input = sessionInputFor(sessionId)
            if (input === undefined || typeof input.addReferences !== 'function') return
            if (typeof input.canInsertReferences === 'function' && input.canInsertReferences() !== true) return
            input.focus?.()
            input.addReferences(references)
          } catch (error) {
            console.log('[dsh-code-server] drag end error', String(error))
          }
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('message', onDragMessage)
          ctx.effect(() => () => window.removeEventListener('message', onDragMessage), 'code-server drag bridge')
        }

        const registerSelectionSource = scope => {
          const inputTriggers = scope.get('inputTriggers')
          if (inputTriggers === undefined || typeof inputTriggers.registerSource !== 'function') return
          scope.effect(() => {
            const dispose = inputTriggers.registerSource({
              trigger: '@',
              name: SELECTION_SOURCE,
              showGroupTitle: false,
              candidates: async () => [],
              onPick: () => undefined,
              codec: {
                clipboardText: ref => ref,
                serialize: ref => Promise.resolve(ref),
              },
              openReference: openSelectionReference,
            })
            selectionSourceRegistered = true
            return () => {
              selectionSourceRegistered = false
              dispose()
            }
          }, 'code-server selection reference source')
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['inputTriggers'], registerSelectionSource)
        } else {
          registerSelectionSource(ctx)
        }
      },
    }
  },
})
