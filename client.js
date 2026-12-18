window.__ModuleLoader__.load({
  id: '@local/dsh-code-server',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PACKAGE = '@local/dsh-code-server'
    const TAB_ID = `${PACKAGE}/code-server`
    const KIND = 'code-server'
    const SELECTION_SOURCE = 'code-server-selection'
    const API = '/api/dsh-code-server'
    const LOCALE_NAMESPACE = 'dshCodeDock'
    const GUIDE_COPY = {
      en: {
        title: 'Code Server',
        description: 'Run code-server and send selections to your draft.',
      },
      zh: {
        title: 'Code Server',
        description: '运行 code-server，将编辑器选区插入草稿。',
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
        if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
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

    function CodeServerBody(props) {
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
      const visible = tabInfo === undefined || tabInfo.tab.visible !== false
      const useSessions = typeof props.useSessions === 'function' ? props.useSessions : () => undefined
      const session = useSessions(snapshot => snapshot?.byId?.[props.sessionId])
      const cwd = typeof session?.cwd === 'string' && session.cwd !== '' ? session.cwd : undefined
      const [status, setStatus] = React.useState({ phase: 'loading' })
      const [frameUrl, setFrameUrl] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const inputActions = props.inputActions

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
        setStatus(previous => ({ ...previous, phase: 'starting', error: undefined }))
        request('/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, cwd }),
          signal: controller.signal,
        }).then(data => {
          if (cancelled) return
          setStatus(data)
          setFrameUrl(typeof data.url === 'string' ? data.url : '')
        }).catch(error => {
          if (cancelled || error?.name === 'AbortError') return
          setStatus({ phase: 'error', error: String(error?.message ?? error) })
        })
        return () => { cancelled = true; controller.abort() }
      }, [props.sessionId, cwd, visible])

      React.useEffect(() => {
        if (!visible || frameUrl === '' || inputActions === undefined) return
        let cancelled = false
        const controller = new AbortController()
        const loop = async () => {
          while (!cancelled) {
            try {
              const response = await fetch(`${API}/events?wait=20000`, { signal: controller.signal })
              if (!response.ok) throw new Error(`HTTP ${response.status}`)
              const data = await response.json()
              let last = 0
              let failed = false
              for (const event of data.events ?? []) {
                if (insertSelection(inputActions, event, sessionInputFor(props.sessionId))) {
                  last = event.seq
                } else {
                  failed = true
                  break
                }
              }
              if (last > 0) {
                await fetch(`${API}/ack`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ seq: last }),
                  signal: controller.signal,
                }).catch(() => {})
                setNotice('Selection inserted into the draft')
                setTimeout(() => { if (!cancelled) setNotice('') }, 2500)
              }
              if (failed) await new Promise(resolve => setTimeout(resolve, 1000))
            } catch (error) {
              if (cancelled || error?.name === 'AbortError') break
              await new Promise(resolve => setTimeout(resolve, 1000))
            }
          }
        }
        void loop()
        return () => { cancelled = true; controller.abort() }
      }, [visible, frameUrl, inputActions, props.sessionId])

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
          body: JSON.stringify({ sessionId: props.sessionId, cwd }),
        }).then(data => {
          setStatus(data)
          setFrameUrl(typeof data.url === 'string' ? data.url : '')
        }).catch(error => {
          setStatus({ phase: 'error', error: String(error?.message ?? error) })
        })
      }

      const phase = status?.phase ?? 'loading'
      const error = status?.error
      const failed = phase === 'error' || phase === 'stopped'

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
        : h('div', { style: { flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dsw-alias-label-secondary)' } }, phase === 'waiting' ? 'Waiting for the session workspace…' : 'Starting code-server…'))
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'locale'],
      markdownFor,
      selectionReference,
      insertSelection,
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
