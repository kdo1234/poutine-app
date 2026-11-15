import { objectReferenceResolutionFor } from '../app/objectReferenceResolution'
import type { ObjectReferenceResolution } from '../domain/referenceResolution'
import type { WorkspaceObject } from '../domain/types'
import { createSqliteIndex } from './nodeSqliteIndex'
import { testReadModelView } from './readModelTestClient'

/** Whole-vault reference resolution over a real SQLite read model holding `objects`. */
export async function readModelReferenceResolution(objects: readonly WorkspaceObject[]): Promise<ObjectReferenceResolution> {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects: [...objects] })
  return objectReferenceResolutionFor(testReadModelView(index))
}

/** Resolution with no read model: ids and labels are empty and parent changes are blocked. */
export function unavailableReferenceResolution(): ObjectReferenceResolution {
  return objectReferenceResolutionFor(null)
}
