import { createDomainContext } from './createDomainContext'
import type { ReferencesApi, ReferencesCoreApi } from './ReferencesContextTypes'

export const [ReferencesCoreInnerProvider, useReferencesCore] = createDomainContext<ReferencesCoreApi>('ReferencesCoreProvider')
export const [ReferencesInnerProvider, useReferences] = createDomainContext<ReferencesApi>('ReferencesProvider')
