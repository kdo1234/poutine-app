import { inboxProjectId, inboxProjectName } from '../domain/inboxProject'
import { isConfiguredObjectId } from '../domain/objectStorage'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import type { KindReferenceResolver, KnownReference, ObjectReferenceResolution } from '../domain/referenceResolution'
import type { ObjectKind } from '../domain/types'
import { blockedParentIdsFromReadModel, parentAssignmentCheck, type ObjectHierarchySource } from './objectHierarchyReadModel'
import { referenceSearchesFor, type ReferenceSearches, type ReferenceSearchSource } from './referenceOptionSearch'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader } from '../services/readModel/client/types'

/**
 * `ObjectReferenceResolution` over the read model: labels of ids from the
 * generic reference searches (src/app/referenceOptionSearch.ts), parent cycle
 * checks from the recursive hierarchy queries. One instance per read-model
 * view (READ-7: render reads through `useReadModelView`; an event resolves through
 * `resolveReadModelView`). Without a read model ids and labels are empty and parent changes
 * are blocked (fail closed).
 */

export type ObjectReferenceResolutionSource = ReferenceSearchSource & ObjectHierarchySource

/** The shared READ-5 message (readModel/readFailures.ts). */
const referenceReadModelUnavailableMessage = readModelUnavailableMessage

function kindReferenceResolver(searches: ReferenceSearches, kind: ObjectKind, known: readonly KnownReference[] = []): KindReferenceResolver {
  return {
    labelFor: (id) => {
      const trimmed = id.trim()
      if (!trimmed) return id
      // Text that isn't an id (a typed name in a draft) comes back unchanged.
      if (!isConfiguredObjectId(trimmed)) return id
      const knownTitle = known.find((entry) => entry.id === trimmed)?.title
      if (knownTitle) return knownTitle
      // '' while the index hasn't answered: nothing rather than a raw id. A confirmed miss is Missing.
      return searches.labelForId(kind, trimmed)
    },
  }
}

/**
 * Loaded objects as a resolver's `known` entries: they answer before the read
 * model (an unsaved rename shows at once), and the read model answers every
 * other id over the whole vault, so a label never falls back to a raw id just
 * because the object is outside a loaded or capped list (READ-1).
 */
export function knownReferencesFrom<T extends { id: string }>(records: readonly T[], title: (record: T) => string): KnownReference[] {
  return records.map((record) => ({ id: record.id, title: title(record) }))
}

/** The system Inbox project, known to every project resolver. */
export const inboxKnownReference: KnownReference = { id: inboxProjectId, title: inboxProjectName }

/** `id`'s display label, or '' when no object (loaded or indexed) has it. */
export function indexedReferenceLabel(resolver: KindReferenceResolver, id: string): string {
  const trimmed = id.trim()
  if (!trimmed) return ''
  const label = resolver.labelFor(trimmed)
  return label === trimmed || label === missingObjectLabel ? '' : label
}

const resolutionByIndex = new WeakMap<object, ObjectReferenceResolution>()
let unavailableResolution: ObjectReferenceResolution | null = null

export function objectReferenceResolutionFor(index: ObjectReferenceResolutionSource): ObjectReferenceResolution {
  if (!index) return (unavailableResolution ??= createObjectReferenceResolution(null))
  let resolution = resolutionByIndex.get(index)
  if (!resolution) {
    resolution = createObjectReferenceResolution(index)
    resolutionByIndex.set(index, resolution)
  }
  return resolution
}

function createObjectReferenceResolution(index: ObjectReferenceResolutionSource): ObjectReferenceResolution {
  const searches = referenceSearchesFor(index)
  return {
    forKind: (kind, known) => kindReferenceResolver(searches, kind, known),
    parentCheck: (kind, childId, parentId) => parentAssignmentCheck(index, kind, childId, parentId),
    blockedParentIds: (kind, id) => blockedParentIdsFromReadModel(index, kind, id) ?? new Set(id.trim() ? [id.trim()] : []),
    get error() { return searches.available ? '' : referenceReadModelUnavailableMessage },
  }
}

/**
 * Runs a pure computation over the reference resolution outside render (a save, a rename,
 * a slash command): every label and id it asks for is fetched through `reader`, and it is
 * re-run until it has every answer (resolveReadModelView). Event-time code resolves
 * references through this, never through a render-time view whose answers may not have
 * arrived.
 */
export function resolveReferences<T>(reader: ReadModelReader, compute: (references: ObjectReferenceResolution) => T): Promise<T> {
  return resolveReadModelView(reader, (view) => compute(objectReferenceResolutionFor(view)))
}
