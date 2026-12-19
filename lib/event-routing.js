/**
 * Predicate deciding whether an event is addressed to one subscriber
 * (a browser tab identified by its client id, session, workspace and editor
 * generation). Missing target fields do not match a filtered subscriber.
 */
export function eventAcceptor({ clientId, workspace, sessionId, generation } = {}) {
  return event => {
    if (event === null || typeof event !== 'object') return false
    if (clientId !== undefined && event.clientId !== clientId) return false
    if (workspace !== undefined && event.workspace !== workspace) return false
    if (sessionId !== undefined && event.sessionId !== sessionId) return false
    if (generation !== undefined && event.generation !== generation) return false
    return true
  }
}
