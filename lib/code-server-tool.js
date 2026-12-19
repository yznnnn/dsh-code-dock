import path from 'node:path'

/**
 * DSH tool `code_server_open`: the agent's way into the same editor action
 * channel the right-click menu and follow-agent use. The tool definition is a
 * plain object (no `@deepseek-ai/dsh-tools` import: this plugin is not bundled
 * with DSH's internal packages).
 */

export const CODE_SERVER_OPEN_TOOL = 'code_server_open'
export const CODE_SERVER_CONTEXT_TOOL = 'code_server_context'

/**
 * @param options.manager - the code-server manager (uses `status` and `editorRequest`).
 * @param options.getOwner - returns the current Code Server tab lease, if any.
 * @returns a registry-ready ToolDefinition.
 */
export function createCodeServerOpenTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_OPEN_TOOL,
    description: 'Open a file in the Code Server sidebar editor of this session and select a line range. '
      + 'Use it to show the user the code you are talking about (for example the line you just explained or changed). '
      + 'Requires the Code Server tab to be open in this session.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path: absolute, or relative to the session workspace.' },
        line: { type: 'integer', description: '1-based line to select. Defaults to 1.' },
        endLine: { type: 'integer', description: 'Optional 1-based last line to select. Defaults to line.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          path: { type: 'string' },
          line: { type: 'integer' },
          endLine: { type: 'integer' },
        },
        required: ['ok', 'path', 'line', 'endLine'],
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Opened ${value.path}:${value.line}${value.endLine === value.line ? '' : `-${value.endLine}`} in Code Server.`,
      }],
    },
    async execute(args, exec) {
      const owner = getOwner()
      if (owner?.sessionId === undefined) {
        throw new Error('Code Server is not open. Ask the user to open the Code Server tab in the sidebar first.')
      }
      const status = manager.status()
      if (status.phase !== 'running') {
        throw new Error(`Code Server is not running (phase: ${String(status.phase)}).`)
      }
      const requestedPath = typeof args?.path === 'string' ? args.path : ''
      if (requestedPath === '') throw new Error('path is required')
      const absolutePath = path.isAbsolute(requestedPath) ? requestedPath : path.resolve(status.workspace ?? '', requestedPath)
      const line = Number.isInteger(args?.line) && args.line >= 1 ? args.line : 1
      const endLine = Number.isInteger(args?.endLine) && args.endLine >= line ? args.endLine : line
      await manager.editorRequest('open', { path: absolutePath, line, endLine })
      return { ok: true, path: absolutePath, line, endLine }
    },
  }
}

export const CODE_SERVER_DEFINITION_TOOL = 'code_server_definition'
export const CODE_SERVER_REFERENCES_TOOL = 'code_server_references'
export const CODE_SERVER_SYMBOLS_TOOL = 'code_server_symbols'

function requireCodeServer({ manager, getOwner }) {
  const owner = getOwner()
  if (owner?.sessionId === undefined) {
    throw new Error('Code Server is not open. Ask the user to open the Code Server tab in the sidebar first.')
  }
  const status = manager.status()
  if (status.phase !== 'running') {
    throw new Error(`Code Server is not running (phase: ${String(status.phase)}).`)
  }
  return status
}

function positionRequest(args, status) {
  const request = {}
  const requestedPath = typeof args?.path === 'string' && args.path !== '' ? args.path : undefined
  if (requestedPath !== undefined) {
    request.path = path.isAbsolute(requestedPath) ? requestedPath : path.resolve(status.workspace ?? '', requestedPath)
  }
  if (Number.isInteger(args?.line) && args.line >= 1) request.line = args.line
  if (Number.isInteger(args?.column) && args.column >= 1) request.column = args.column
  return request
}

const LOCATION_LIST_SCHEMA = {
  type: 'object',
  properties: {
    locations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          line: { type: 'integer' },
          column: { type: 'integer' },
          endLine: { type: 'integer' },
          endColumn: { type: 'integer' },
        },
        required: ['path', 'line', 'column', 'endLine', 'endColumn'],
        additionalProperties: false,
      },
    },
  },
  required: ['locations'],
  additionalProperties: false,
}

const SYMBOL_LIST_SCHEMA = {
  type: 'object',
  properties: {
    symbols: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          kind: { type: 'string' },
          startLine: { type: 'integer' },
          endLine: { type: 'integer' },
          depth: { type: 'integer' },
          detail: { type: 'string' },
        },
        required: ['name', 'kind', 'startLine', 'endLine', 'depth'],
        additionalProperties: false,
      },
    },
  },
  required: ['symbols'],
  additionalProperties: false,
}

function renderLocations(kind, value) {
  const locations = value.locations
  if (locations.length === 0) return [{ type: 'text', text: `No ${kind} found.` }]
  const lines = locations.slice(0, 50).map(location => `- ${location.path}:${location.line}:${location.column}`)
  if (locations.length > 50) lines.push(`… and ${locations.length - 50} more`)
  return [{ type: 'text', text: `${locations.length} ${kind}${locations.length === 1 ? '' : 's'}:\n${lines.join('\n')}` }]
}

const POSITION_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'File path (absolute, or relative to the workspace). Omit to use the active editor and its cursor.' },
    line: { type: 'integer', description: '1-based line of the symbol. Defaults to the cursor line when path is omitted.' },
    column: { type: 'integer', description: '1-based column of the symbol. Defaults to the cursor column when path is omitted.' },
  },
  additionalProperties: false,
}

function createLocationTool({ manager, getOwner, name, type, kind, description }) {
  return {
    name,
    description,
    parameters: POSITION_PARAMETERS,
    output: {
      schema: LOCATION_LIST_SCHEMA,
      render: (_args, value) => renderLocations(kind, value),
    },
    async execute(args) {
      const status = requireCodeServer({ manager, getOwner })
      const result = await manager.editorRequest(type, positionRequest(args, status))
      if (result === null || typeof result !== 'object' || !Array.isArray(result.locations)) {
        throw new Error(`Code Server returned no ${kind} result`)
      }
      return result
    },
  }
}

/** DSH tool `code_server_definition`: language-server definition lookup. */
export function createCodeServerDefinitionTool({ manager, getOwner }) {
  return createLocationTool({
    manager,
    getOwner,
    name: CODE_SERVER_DEFINITION_TOOL,
    type: 'definition',
    kind: 'definition',
    description: 'Find where the symbol at a position is defined using the Code Server language server. Pass path/line/column, or omit them to use the current editor cursor. Use this instead of grepping when you need the definition of a function, class or variable.',
  })
}

/** DSH tool `code_server_references`: language-server references lookup. */
export function createCodeServerReferencesTool({ manager, getOwner }) {
  return createLocationTool({
    manager,
    getOwner,
    name: CODE_SERVER_REFERENCES_TOOL,
    type: 'references',
    kind: 'reference',
    description: 'Find all references of the symbol at a position using the Code Server language server. Pass path/line/column, or omit them to use the current editor cursor. Use it before changing a function or variable to see who uses it.',
  })
}

/** DSH tool `code_server_symbols`: the document outline (document symbols) of a file. */
export function createCodeServerSymbolsTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_SYMBOLS_TOOL,
    description: 'List the document symbols (functions, classes, variables, …) of a file with line ranges, from the Code Server language server. Use it to understand a file structure without reading the whole file. Omit path to use the active editor file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute, or relative to the workspace). Omit to use the active editor file.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: SYMBOL_LIST_SCHEMA,
      render: (_args, value) => {
        if (value.symbols.length === 0) return [{ type: 'text', text: 'No document symbols found.' }]
        const lines = value.symbols.slice(0, 200).map(symbol => `${'  '.repeat(symbol.depth)}- ${symbol.name} (${symbol.kind}) ${symbol.startLine}-${symbol.endLine}${symbol.detail === undefined ? '' : ` — ${symbol.detail}`}`)
        if (value.symbols.length > 200) lines.push(`… and ${value.symbols.length - 200} more`)
        return [{ type: 'text', text: `${value.symbols.length} symbols:\n${lines.join('\n')}` }]
      },
    },
    async execute(args) {
      const status = requireCodeServer({ manager, getOwner })
      const request = {}
      const requestedPath = typeof args?.path === 'string' && args.path !== '' ? args.path : undefined
      if (requestedPath !== undefined) {
        request.path = path.isAbsolute(requestedPath) ? requestedPath : path.resolve(status.workspace ?? '', requestedPath)
      }
      const result = await manager.editorRequest('documentSymbol', request)
      if (result === null || typeof result !== 'object' || !Array.isArray(result.symbols)) {
        throw new Error('Code Server returned no document symbols')
      }
      return result
    },
  }
}

/**
 * DSH tool `code_server_context`: query what the user is looking at in the
 * Code Server editor tab (active file, selection, visible range, active tab,
 * dirty state, open editors).
 */
export function createCodeServerContextTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_CONTEXT_TOOL,
    description: 'Get what the user is currently looking at in the Code Server sidebar editor: the active file, its selected line range and columns, visible line range, whether it is unsaved, the active tab (text or diff), and the list of open editor files. Use it when the user refers to "this code" or "this file" without sending a selection.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          active: {
            oneOf: [
              { type: 'null' },
              {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  languageId: { type: 'string' },
                  isDirty: { type: 'boolean' },
                  selection: {
                    type: 'object',
                    properties: {
                      startLine: { type: 'integer' },
                      endLine: { type: 'integer' },
                      startColumn: { type: 'integer' },
                      endColumn: { type: 'integer' },
                    },
                    required: ['startLine', 'endLine', 'startColumn', 'endColumn'],
                    additionalProperties: false,
                  },
                  visibleRange: {
                    type: 'object',
                    properties: {
                      startLine: { type: 'integer' },
                      endLine: { type: 'integer' },
                    },
                    required: ['startLine', 'endLine'],
                    additionalProperties: false,
                  },
                },
                required: ['path', 'languageId', 'isDirty', 'selection', 'visibleRange'],
                additionalProperties: false,
              },
            ],
          },
          activeTab: {
            oneOf: [
              { type: 'null' },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string' },
                  path: { type: 'string' },
                  original: { type: 'string' },
                  modified: { type: 'string' },
                  label: { type: 'string' },
                },
                required: ['kind'],
                additionalProperties: false,
              },
            ],
          },
          editors: { type: 'array', items: { type: 'string' } },
        },
        required: ['active', 'activeTab', 'editors'],
        additionalProperties: false,
      },
      render: (_args, value) => {
        const active = value.active
        const parts = []
        if (active === null) parts.push('No active text editor.')
        else {
          parts.push(`Active editor: ${active.path} (${active.languageId}), lines ${active.selection.startLine}-${active.selection.endLine}, columns ${active.selection.startColumn}-${active.selection.endColumn}, visible lines ${active.visibleRange.startLine}-${active.visibleRange.endLine}${active.isDirty ? ', unsaved changes' : ''}.`)
        }
        if (value.activeTab !== null && value.activeTab.kind === 'diff') {
          parts.push(`Active tab: diff (modified ${value.activeTab.modified}, original ${value.activeTab.original}).`)
        }
        if (value.editors.length > 0) parts.push(`Open editors: ${value.editors.join(', ')}.`)
        return [{ type: 'text', text: parts.join(' ') }]
      },
    },
    async execute(_args, exec) {
      requireCodeServer({ manager, getOwner })
      const state = await manager.editorRequest('state')
      if (state === null || typeof state !== 'object' || state.active === undefined || !Array.isArray(state.editors)) {
        throw new Error('Code Server returned no editor state')
      }
      return state
    },
  }
}

function pathRequest(args, status) {
  const request = {}
  const requestedPath = typeof args?.path === 'string' && args.path !== '' ? args.path : undefined
  if (requestedPath !== undefined) {
    request.path = path.isAbsolute(requestedPath) ? requestedPath : path.resolve(status.workspace ?? '', requestedPath)
  }
  return request
}

export const CODE_SERVER_TERMINAL_TOOL = 'code_server_terminal'
export const CODE_SERVER_FORMAT_TOOL = 'code_server_format'
export const CODE_SERVER_RENAME_TOOL = 'code_server_rename'
export const CODE_SERVER_ORGANIZE_IMPORTS_TOOL = 'code_server_organize_imports'

/** DSH tool `code_server_terminal`: visible integrated terminals (run/list/read/stop). */
export function createCodeServerTerminalTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_TERMINAL_TOOL,
    description: 'Work with Code Server integrated terminals (visible in the editor). action="run" starts a command in a named terminal and shows it — use this for long-running or user-visible processes (dev server, watch mode); for one-off commands whose output you just need, use your own terminal tool. action="list" lists terminals; action="read" (id) returns a terminal output; action="stop" (id) disposes it.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['run', 'list', 'read', 'stop'], description: 'run | list | read | stop' },
        command: { type: 'string', description: 'Command line to run (action=run).' },
        name: { type: 'string', description: 'Optional terminal name (action=run).' },
        id: { type: 'string', description: 'Terminal id from run/list (action=read or stop).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          command: { type: 'string' },
          running: { type: 'boolean' },
          exitCode: { type: 'integer' },
          output: { type: 'string' },
          stopped: { type: 'boolean' },
          terminals: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                command: { type: 'string' },
                running: { type: 'boolean' },
                exitCode: { type: 'integer' },
              },
              required: ['id', 'name', 'command', 'running'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        if (Array.isArray(value.terminals)) {
          if (value.terminals.length === 0) return [{ type: 'text', text: 'No terminals.' }]
          const lines = value.terminals.map(terminal => `- ${terminal.id} ${terminal.running ? 'running' : 'stopped'}${terminal.exitCode === undefined ? '' : ` (exit ${terminal.exitCode})`}: ${terminal.name} — ${terminal.command}`)
          return [{ type: 'text', text: `Terminals:\n${lines.join('\n')}` }]
        }
        if (typeof value.output === 'string') {
          const header = `Terminal ${value.id} (${value.name}) ${value.running ? 'running' : 'stopped'}${value.exitCode === undefined ? '' : ` (exit ${value.exitCode})`}: ${value.command}\n`
          const body = value.output.length > 6000 ? `…${value.output.slice(-6000)}` : value.output
          return [{ type: 'text', text: `${header}${body === '' ? '(no output yet)' : body}` }]
        }
        if (value.stopped === true) return [{ type: 'text', text: `Stopped terminal ${value.id}.` }]
        return [{ type: 'text', text: `Started terminal ${value.id} (${value.name}): ${value.command}. Read its output with code_server_terminal {action:"read", id:"${value.id}"}.` }]
      },
    },
    async execute(args) {
      requireCodeServer({ manager, getOwner })
      if (args?.action === 'run') {
        if (typeof args.command !== 'string' || args.command.trim() === '') throw new Error('command is required for action=run')
        const result = await manager.editorRequest('terminalRun', { command: args.command, ...(typeof args.name === 'string' && args.name !== '' ? { name: args.name } : {}) })
        if (result === null || typeof result !== 'object') throw new Error('Code Server returned no terminal result')
        return result
      }
      if (args?.action === 'list') {
        const result = await manager.editorRequest('terminalList')
        if (result === null || typeof result !== 'object' || !Array.isArray(result.terminals)) throw new Error('Code Server returned no terminal list')
        return result
      }
      if (args?.action === 'read' || args?.action === 'stop') {
        if (typeof args.id !== 'string' || args.id === '') throw new Error(`id is required for action=${String(args.action)}`)
        const result = await manager.editorRequest(args.action === 'read' ? 'terminalRead' : 'terminalStop', { id: args.id })
        if (result === null || typeof result !== 'object') throw new Error('Code Server returned no terminal result')
        return result
      }
      throw new Error('action must be run, list, read or stop')
    },
  }
}

/** DSH tool `code_server_format`: format a file with the editor's configured formatter. */
export function createCodeServerFormatTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_FORMAT_TOOL,
    description: 'Format a file with the Code Server editor configured formatter (Prettier / ESLint / built-in) and save it. Omit path to use the active editor. Use after making edits so the file matches the project style.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'File path (absolute or relative). Omit to use the active editor.' } },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { path: { type: 'string' }, changed: { type: 'boolean' }, edits: { type: 'integer' } },
        required: ['path', 'changed', 'edits'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.changed ? `Formatted ${value.path} (${value.edits} edits).` : `No formatting changes for ${value.path}.` }],
    },
    async execute(args) {
      const status = requireCodeServer({ manager, getOwner })
      const result = await manager.editorRequest('format', pathRequest(args, status))
      if (result === null || typeof result !== 'object' || typeof result.changed !== 'boolean') throw new Error('Code Server returned no format result')
      return result
    },
  }
}

/** DSH tool `code_server_rename`: language-server semantic rename across files. */
export function createCodeServerRenameTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_RENAME_TOOL,
    description: 'Rename a symbol using the Code Server language server (semantic rename across files) and save the changed files. Pass the path/line/column of the symbol and the new name, or omit the position to use the current editor cursor. Use this instead of text replacement when renaming a function, class or variable.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path. Omit to use the active editor.' },
        line: { type: 'integer', description: '1-based line of the symbol.' },
        column: { type: 'integer', description: '1-based column of the symbol.' },
        newName: { type: 'string', description: 'New name for the symbol.' },
      },
      required: ['newName'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { changed: { type: 'boolean' }, files: { type: 'array', items: { type: 'string' } } },
        required: ['changed', 'files'],
        additionalProperties: false,
      },
      render: (_args, value) => value.changed
        ? [{ type: 'text', text: `Renamed in ${value.files.length} file(s):\n${value.files.map(file => `- ${file}`).join('\n')}` }]
        : [{ type: 'text', text: 'Rename produced no edits.' }],
    },
    async execute(args) {
      const status = requireCodeServer({ manager, getOwner })
      const request = { ...positionRequest(args, status), newName: args?.newName }
      const result = await manager.editorRequest('rename', request)
      if (result === null || typeof result !== 'object' || typeof result.changed !== 'boolean') throw new Error('Code Server returned no rename result')
      return result
    },
  }
}

/** DSH tool `code_server_organize_imports`: organize imports via the language server. */
export function createCodeServerOrganizeImportsTool({ manager, getOwner }) {
  return {
    name: CODE_SERVER_ORGANIZE_IMPORTS_TOOL,
    description: 'Organize imports in a file with the Code Server language server (remove unused imports, sort/merge them) and save it. Omit path to use the active editor.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'File path. Omit to use the active editor.' } },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { path: { type: 'string' }, changed: { type: 'boolean' } },
        required: ['path', 'changed'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.changed ? `Organized imports in ${value.path}.` : `Imports already organized in ${value.path}.` }],
    },
    async execute(args) {
      const status = requireCodeServer({ manager, getOwner })
      const result = await manager.editorRequest('organizeImports', pathRequest(args, status))
      if (result === null || typeof result !== 'object' || typeof result.changed !== 'boolean') throw new Error('Code Server returned no organizeImports result')
      return result
    },
  }
}
