import { vaultPathForObject } from '../../domain/objectSchemas'
import { objectKindForId } from '../../domain/objectKindConfig'
import { objectDisplayTitle } from '../../domain/objectTitles'
import type { ObjectKind, WorkspaceObject } from '../../domain/types'
import type { RunDeleteSet } from '../deleteOperationRunner'
import { saveManySaveMutation, type SaveManyRequest } from '../objectMutationCoordinator'

export function saveUpdatedReferencingObjectMutations(
  updatedObjects: readonly WorkspaceObject[],
  objectById: ReadonlyMap<string, WorkspaceObject>,
): SaveManyRequest['mutations'] {
  const mutations: SaveManyRequest['mutations'] = []
  for (const object of updatedObjects) {
    const kind = objectKindForId(object.id)
    const previous = objectById.get(object.id)
    if (!kind || !previous) continue
    mutations.push(saveManySaveMutation(kind, object, previous, vaultPathForObject(kind, object.id)))
  }
  return mutations
}


/** The merged-away objects go as one delete operation, after the saves landed. No link check: the merge rewrote their links first. */
export async function deleteMergedAway(
  runDeleteSet: RunDeleteSet,
  title: string,
  kind: ObjectKind,
  ids: readonly string[],
  objectById: ReadonlyMap<string, WorkspaceObject>,
): Promise<boolean> {
  if (ids.length === 0) return true
  return runDeleteSet(title, ids.map((id) => {
    const object = objectById.get(id)
    return { kind, id, title: object ? objectDisplayTitle(kind, object) : id }
  }))
}
