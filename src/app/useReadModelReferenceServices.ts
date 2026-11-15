import { useMemo } from 'react'
import type { ReadModelView } from '../services/readModel/client/types'
import { loadedObjectIdTaken } from './objectIdReadModel'
import { objectReferenceResolutionFor } from './objectReferenceResolution'
import { referenceSearchesFor } from './referenceOptionSearch'

/**
 * The read-model reference services the app shell hands to panels (READ-1): picker search per
 * referenced kind, label/id resolution over the whole vault, and the new-id collision check.
 * Searches and resolution read through the shell's view (one instance until an answer they
 * served changes). The new-id check here is the loaded objects'; the whole vault answers
 * through the reader when the id is created (objectIdReadModel.ts).
 */
export function useReadModelReferenceServices(
  readModelView: ReadModelView,
  isWorkspaceObjectPersisted: (id: string) => boolean,
) {
  const referenceSearches = useMemo(() => referenceSearchesFor(readModelView), [readModelView])
  const objectReferences = useMemo(() => objectReferenceResolutionFor(readModelView), [readModelView])
  const objectIdTaken = useMemo(() => loadedObjectIdTaken((id) => isWorkspaceObjectPersisted(id)), [isWorkspaceObjectPersisted])
  return { referenceSearches, objectReferences, objectIdTaken }
}
