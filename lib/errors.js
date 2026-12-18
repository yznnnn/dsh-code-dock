/** Attach an HTTP status to an error the bridge maps to a response. */
export function statusError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}
