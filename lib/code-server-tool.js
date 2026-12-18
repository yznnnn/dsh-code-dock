import path from 'node:path'

/**
 * DSH tool `code_server_open`: the agent's way into the same editor action
 * channel the right-click menu and follow-agent use. The tool definition is a
 * plain object (no `@deepseek-ai/dsh-tools` import: this plugin is not bundled
 * with DSH's internal packages).
 */

export const CODE_SERVER_OPEN_TOOL = 'code_server_open'

/**
 * @param options.manager - the code-server manager (uses `status` and `editorAction`).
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
        throw new Error('Code Server is not open for this session. Ask the user to open the Code Server tab in the sidebar first.')
      }
      const sessionId = exec?.agent?.session?.id
      if (sessionId !== owner.sessionId) {
        throw new Error('The Code Server tab belongs to another session. Open the Code Server tab in this session first.')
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
      await manager.editorAction('open', { path: absolutePath, line, endLine })
      return { ok: true, path: absolutePath, line, endLine }
    },
  }
}
