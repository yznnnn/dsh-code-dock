export const CODE_SERVER_READ_ONLY_TOOLS = Object.freeze([
  'code_server_open',
  'code_server_context',
  'code_server_definition',
  'code_server_references',
  'code_server_symbols',
])

export const CODE_SERVER_FILE_EDIT_TOOLS = Object.freeze([
  'code_server_format',
  'code_server_rename',
  'code_server_organize_imports',
])

export const CODE_SERVER_TERMINAL_TOOL = 'code_server_terminal'

export const CODE_SERVER_ALL_TOOLS = Object.freeze([
  ...CODE_SERVER_READ_ONLY_TOOLS,
  ...CODE_SERVER_FILE_EDIT_TOOLS,
  CODE_SERVER_TERMINAL_TOOL,
])

export function enabledToolNames({ allowFileEdits = false, allowTerminal = false } = {}) {
  return [
    ...CODE_SERVER_READ_ONLY_TOOLS,
    ...(allowFileEdits ? CODE_SERVER_FILE_EDIT_TOOLS : []),
    ...(allowTerminal ? [CODE_SERVER_TERMINAL_TOOL] : []),
  ]
}

function short(value, limit = 240) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * Return the `ask` decision for operations that can execute commands or write
 * files. DSH turns this into `ctx.approval.request` and records the decision in
 * the calling session. Approval policy `never` therefore fails closed.
 */
export function approvalAsk(exec) {
  const name = exec?.name
  const args = exec?.arguments ?? {}
  if (CODE_SERVER_FILE_EDIT_TOOLS.includes(name)) {
    const target = short(args.path ?? 'the active editor')
    const action = name === 'code_server_rename'
      ? `rename a symbol to ${short(args.newName)} in ${target}`
      : name === 'code_server_format' ? `format and save ${target}` : `organize imports and save ${target}`
    return {
      kind: 'ask',
      reason: `Code Server will ${action}. This edits files outside the DSH file-tool pipeline.`,
      displayReason: {
        en: 'Code Server wants to modify files in its editor.',
        zh: 'Code Server 想要在编辑器中修改文件。',
      },
    }
  }
  if (name === CODE_SERVER_TERMINAL_TOOL && args.action === 'run') {
    return {
      kind: 'ask',
      reason: `Code Server will run this command in its visible integrated terminal, outside the DSH tool sandbox: ${short(args.command)}`,
      displayReason: {
        en: 'Code Server wants to run a command in its integrated terminal.',
        zh: 'Code Server 想要在集成终端中执行命令。',
      },
    }
  }
  return undefined
}

/** Register the approval gate; every non-owned tool passes through `next()`. */
export function registerToolPolicy(ctx, { canUse } = {}) {
  if (typeof ctx?.on !== 'function') return undefined
  return ctx.on('tools/pre-execute', (exec, next) => {
    const ask = approvalAsk(exec)
    if (ask === undefined) return next()
    if (typeof canUse === 'function') {
      try {
        canUse(exec)
      } catch (error) {
        return { kind: 'deny', reason: String(error?.message ?? error) }
      }
    }
    return ask
  })
}
