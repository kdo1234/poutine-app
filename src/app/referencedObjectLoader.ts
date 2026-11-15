import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { logRuntimeError } from '../services/logger'

/**
 * A reference picked from a read-model picker may name an object that is not
 * loaded (the picker searches the whole vault). Hydrating it from its file and
 * publishing it the way an opened panel publishes its object lets the panel's
 * label and id resolvers see it. Fire-and-forget: a missing or unreadable file
 * publishes nothing.
 */
export function makeReferencedObjectLoader(deps: {
  getObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  publish: (kind: ObjectKind, object: WorkspaceObject) => void
}) {
  return (kind: ObjectKind, id: string) => {
    if (!id) return
    void (async () => {
      try {
        const object = await deps.getObject(kind, id)
        if (object) deps.publish(kind, object)
      } catch (error) {
        logRuntimeError('vault.referenced_object_read_failed', error)
      }
    })()
  }
}

