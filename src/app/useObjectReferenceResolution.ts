import { useMemo } from 'react'
import type { ObjectReferenceResolution } from '../domain/referenceResolution'
import type { ReadModelView } from '../services/readModel/client/types'

import { useReadModelView } from './readModel/hooks'

import { objectReferenceResolutionFor } from './objectReferenceResolution'

/**
 * Whole-vault reference resolution over the read model (one instance per view: a view whose
 * answers changed gets a fresh one). Pass the component's own view when it already has one,
 * so its reads share the component's tracking.
 */
export function useObjectReferenceResolution(view?: ReadModelView): ObjectReferenceResolution {
  const ownView = useReadModelView()
  const readModel = view ?? ownView
  return useMemo(() => objectReferenceResolutionFor(readModel), [readModel])
}
