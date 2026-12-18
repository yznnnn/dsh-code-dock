/**
 * Follow-the-agent helpers.
 *
 * DSH's `edit`, `write` and `apply_patch` tools put the full before/after text
 * of every changed file on the canonical tool result `value`. These pure
 * helpers turn that value into the small facts the Host needs to reveal the
 * change in code-server: the file path and the changed line range.
 */

/**
 * Extract the full-file edits from one successful tool result.
 *
 * `edit` / `write` expose `{ path, before, after }`; `apply_patch` exposes
 * `operations[].changes[]`. Both carry a `meta.diffs` array (possibly empty for
 * a create), which keeps non-edit results with a coincidentally similar value
 * shape from being mistaken for file edits.
 *
 * @param result - a `tools/result` outcome.
 * @returns full-file edits; `before` is null for a newly created file.
 */
export function fileEditsFromToolResult(result) {
  if (result === null || typeof result !== 'object' || result.isError === true) return []
  const meta = result.meta
  if (meta === null || typeof meta !== 'object' || !Array.isArray(meta.diffs)) return []
  const value = result.value
  if (value === null || typeof value !== 'object') return []

  if (typeof value.path === 'string' && typeof value.after === 'string') {
    return [{
      path: value.path,
      before: typeof value.before === 'string' ? value.before : null,
      after: value.after,
    }]
  }

  if (Array.isArray(value.operations)) {
    const edits = []
    for (const operation of value.operations) {
      if (operation === null || typeof operation !== 'object') continue
      if (operation.status !== 'completed' && operation.status !== 'failed') continue
      if (!Array.isArray(operation.changes)) continue
      for (const change of operation.changes) {
        if (change === null || typeof change !== 'object') continue
        if (typeof change.path !== 'string' || typeof change.after !== 'string') continue
        edits.push({
          path: change.path,
          before: typeof change.before === 'string' ? change.before : null,
          after: change.after,
        })
      }
    }
    return edits
  }

  return []
}

/**
 * Line range (1-based, inclusive) in the post-edit text that differs from the
 * pre-edit text. Uses the common prefix/suffix, so a single hunk is exact and
 * scattered hunks are covered by one span.
 *
 * @param before - prior file text, or null for a newly created file.
 * @param after - post-edit file text.
 * @returns the changed range, or undefined when nothing changed.
 */
export function changedLineRange(before, after) {
  if (typeof after !== 'string') return undefined
  const afterLines = after.split(/\r?\n/)
  if (before === null || before === undefined) {
    const count = after.endsWith('\n') ? afterLines.length - 1 : afterLines.length
    return { startLine: 1, endLine: Math.max(1, count) }
  }
  if (typeof before !== 'string' || before === after) return undefined
  const beforeLines = before.split(/\r?\n/)
  let prefix = 0
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) suffix += 1
  const startLine = Math.min(prefix + 1, afterLines.length)
  const endLine = Math.max(startLine, afterLines.length - suffix)
  return { startLine, endLine }
}
