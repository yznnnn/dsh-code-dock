window.__ModuleLoader__.load({
  id: '@local/dsh-code-server',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PACKAGE = '@local/dsh-code-server'
    const TAB_ID = `${PACKAGE}/code-server`
    const KIND = 'code-server'
    const API = '/api/dsh-code-server'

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

    function fence(text) {
      let longest = 2
      for (const match of String(text).matchAll(/`+/g)) longest = Math.max(longest, match[0].length)
      return '`'.repeat(longest + 1)
    }

    function markdownFor(event) {
      const path = event.relativePath || event.absolutePath || 'selection'
      const label = `${path}:${lineRange(event)}`
      const codeFence = fence(event.text)
      const language = event.languageId || ''
      return `\`${label}\`\n\n${codeFence}${language}\n${event.text}\n${codeFence}\n`
    }

    function insertSelection(inputActions, event) {
      if (inputActions === undefined || event === null || typeof event !== 'object') return false
      try {
        if (typeof inputActions.captureInsertion === 'function' && typeof inputActions.insertText === 'function') {
          const span = inputActions.captureInsertion()
          if (inputActions.insertText(markdownFor(event), span) === true) return true
        }
        if (typeof inputActions.insertQuote === 'function') {
          return inputActions.insertQuote(String(event.text)) === true
        }
      } catch { /* fall through */ }
      return false
    }

    function CodeServerIcon() {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 18,
        height: 18,
        'aria-hidden': true,
        style: { display: 'block' },
      },
      h('rect', { x: 2, y: 3, width: 20, height: 18, rx: 4, fill: '#2b6de0' }),
      h('path', {
        d: 'M8.5 8.5 5.5 12l3 3.5M15.5 8.5l3 3.5-3 3.5M13.5 6.5l-3 11',
        fill: 'none',
        stroke: '#fff',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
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
      }, [props.sessionId, cwd])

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
                if (insertSelection(inputActions, event)) {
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
      }, [visible, frameUrl, inputActions])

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

      const stop = async () => {
        try {
          const data = await request('/stop', { method: 'POST' })
          setStatus(data)
          setFrameUrl('')
        } catch (error) {
          setStatus(previous => ({ ...previous, phase: 'error', error: String(error?.message ?? error) }))
        }
      }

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
      const phaseLabel = phase === 'starting' && typeof status?.progress === 'string' && status.progress !== '' ? status.progress : phase
      const error = status?.error
      const workspace = status?.workspace || cwd || ''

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
      h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          minHeight: '32px',
          padding: '0 10px',
          borderBottom: '1px solid var(--dsw-alias-border-l2)',
          fontSize: '12px',
          color: 'var(--dsw-alias-label-secondary)',
          flex: '0 0 auto',
        },
      },
      h(CodeServerIcon),
      h('span', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, 'Code Server'),
      h('span', { title: workspace, style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, workspace),
      h('span', null, phaseLabel),
      frameUrl !== '' ? h('button', { type: 'button', onClick: stop, style: { cursor: 'pointer' } }, 'Stop') : null,
      phase === 'error' || phase === 'stopped' ? h('button', { type: 'button', onClick: retry, style: { cursor: 'pointer' } }, 'Retry') : null),
      notice !== '' ? h('div', { style: { padding: '4px 10px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', flex: '0 0 auto' } }, notice) : null,
      phase === 'error' ? h('div', { style: { padding: '12px', color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', overflow: 'auto' } }, error || 'code-server failed') : null,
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
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        const slots = ctx.get('slots') ?? ctx.slots
        const tabs = ctx.get('sidebarRightTabs') ?? ctx.sidebarRightTabs
        if (slots === undefined || tabs === undefined) return
        ctx.effect(() => tabs.register({
          id: TAB_ID,
          kind: KIND,
          keepMounted: true,
          title: () => 'Code Server',
          guide: [{
            order: 20,
            title: () => 'Code Server',
            description: () => 'Run code-server in this session and send editor selections to the DSH draft.',
          }],
        }), 'code-server tab type')
        ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
        }, CodeServerBody)), 'code-server tab body')
      },
    }
  },
})
