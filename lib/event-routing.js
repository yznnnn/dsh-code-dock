/**
 * Predicate deciding whether an event is addressed to one subscriber
 * (a browser tab identified by its client id and workspace).
 *
 * Events without a clientId are legacy/untargeted and reach any subscriber of
 * the workspace; events without a workspace match any workspace.
 */
export function eventAcceptor({ clientId, workspace } = {}) {
  return event =>
    (workspace === undefined || event.workspace === undefined || event.workspace === workspace)
    && (event.clientId === undefined || event.clientId === clientId)
}
