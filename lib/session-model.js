import { statusError } from './errors.js'

export const DEFAULT_TIMEOUT_MS = 120_000

/**
 * Text-only model calls against the model currently selected by a DSH session.
 *
 * `getAgents` / `getLlm` are accessors because the DSH services can come and
 * go while the plugin is active; they are resolved on every call.
 */
export function createSessionModel({ getAgents = () => undefined, getLlm = () => undefined } = {}) {
  function resolve(sessionId) {
    const agents = getAgents()
    const agent = agents?.get?.(sessionId)
    if (agent === undefined) {
      throw statusError(409, 'The DSH session that opened code-server is no longer active')
    }
    const selection = agent.model?.current?.()
    if (selection === undefined) {
      throw statusError(409, 'The current DSH session has no model selected')
    }
    return selection
  }

  /**
   * Run one text-only completion with the given selection and return the
   * accumulated text. Timeouts are applied here; the caller's `signal` is
   * composed with the timeout so a cancelled request stops the model call.
   */
  async function completeText({
    sessionId,
    selection,
    system,
    user,
    maxTokens,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
  }) {
    const llm = getLlm()
    if (llm === undefined || llm === null || (typeof llm.stream !== 'function' && typeof llm.prepareCall !== 'function')) {
      throw statusError(503, 'The DSH LLM service is unavailable')
    }
    if (selection === null || selection === undefined || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
      throw statusError(409, 'The current DSH session has no model selected')
    }
    const config = {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }
    const timeout = AbortSignal.timeout(timeoutMs)
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let text = ''
    let finish
    try {
      const call = typeof llm.prepareCall === 'function'
        ? await llm.prepareCall(config, requestSignal)
        : undefined
      const options = {
        ...(call?.config ?? config),
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        system,
        ...(maxTokens === undefined ? {} : { maxTokens }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }
      const stream = call !== undefined && typeof call.stream === 'function'
        ? call.stream(options)
        : llm.stream(options)
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        else if (chunk?.type === 'finish') finish = chunk.reason
      }
    } catch (error) {
      if (timeout.aborted) throw statusError(504, 'The model request timed out')
      throw error
    }
    if (timeout.aborted) throw statusError(504, 'The model request timed out')
    if (finish !== undefined) {
      if (finish.kind === 'error' || finish.kind === 'aborted') {
        const error = new Error(finish.failure?.message || 'The model request failed')
        if (finish.failure?.code !== undefined) error.code = finish.failure.code
        throw error
      }
      if (finish.kind === 'tool-calls') {
        throw new Error('The model requested tools; expected a text-only completion')
      }
    }
    return text
  }

  return { resolve, completeText }
}
