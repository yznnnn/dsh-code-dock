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
