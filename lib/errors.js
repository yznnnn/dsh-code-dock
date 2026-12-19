/** Attach an HTTP status to an error the bridge maps to a response. */
export function statusError(status, message, code) {
  const error = new Error(message)
  error.status = status
  if (code !== undefined) error.code = code
  return error
}
