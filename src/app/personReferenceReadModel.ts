import type { PersonSummary } from '../domain/kindTypes.generated'
import { personSurvivorId } from '../domain/personIds'
import { readModelRead } from '../services/readModel/readFailures'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ReadModelListQuerySource } from './readModelListRows'
import { queryPersonReadModelRows } from './personReadModelRows'
import { datedReadModelListQueryInput, readModelByIdQueryInput } from './readModelQueryInputs'
import { objectKindForId } from '../domain/objectKindConfig'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { objectReferenceResolutionFor, type ObjectReferenceResolutionSource } from './objectReferenceResolution'

const PERSON_REFERENCE_LIMIT = 25

export function personSummaryForIdFromReadModel(
  readModel: ReadModelListQuerySource | null | undefined,
  id: string,
  today: string,
): PersonSummary | null {
  if (!id.trim()) return null
  return queryPersonReadModelRows(readModel, readModelByIdQueryInput<'person'>({
    id,
    extraFilters: { archive: 'withArchived' },
    today,
    limit: 1,
  })).rows.find((row) => row.id === id) ?? null
}

export function listPersonSummariesFromReadModel(
  readModel: ReadModelListQuerySource | null | undefined,
  query: string,
  today: string,
): PersonSummary[] {
  return queryPersonReadModelRows(readModel, datedReadModelListQueryInput<'person'>(
    query,
    { archive: 'withArchived', sort: 'name', direction: 'asc' },
    today,
    PERSON_REFERENCE_LIMIT,
  )).rows
}

/**
 * The survivor of a merged-away person id (FR74). A live person (one the reference
 * resolution can name) is not redirected. Null when `id` is not a person, is live,
 * or no survivor's `mergedIds` lists it.
 */
export function mergedAwayPersonSurvivorId(
  readModel: ObjectReferenceResolutionSource,
  id: string,
): string | null {
  if (objectKindForId(id) !== 'person' || !readModel) return null
  const people = objectReferenceResolutionFor(readModel).forKind('person')
  if (people.labelFor(id) !== missingObjectLabel) return null
  const survivor = readModelRead(() => readModel.read('personRedirects', { ids: [id] }))
  const survivorId = survivor.status === 'ok' ? survivor.value[id] : undefined
  return survivorId && survivorId !== id ? survivorId : null
}

/** A person's display name over the whole vault (the reference resolution, READ-1); the id when
 *  no person has it. A merged-away id (a reference saved before the merge synced) is shown by
 *  its survivor's name (the synced `mergedIds` redirect). */
export function personNameForIdFromReadModel(
  readModel: ObjectReferenceResolutionSource,
  id: string,
): string {
  if (!readModel) return id
  const people = objectReferenceResolutionFor(readModel).forKind('person')
  const survivorId = mergedAwayPersonSurvivorId(readModel, id)
  return people.labelFor(survivorId ?? id)
}

/**
 * The person that already holds `email` anywhere in the vault ('' when none, null when the
 * read model can't answer — unknown is never "nobody", READ-2): the auto-merge survivor
 * among the address's holders (email-born id first, then the oldest), from the read
 * model's person index — never a loaded-record scan, so a holder that is not loaded is
 * still attached to instead of duplicated.
 */
export function emailHolderIdFromReadModel(
  index: ReadModelView | null | undefined,
  email: string,
): string | null {
  const holders = readModelRead(() => index?.read('personIdsForEmail', { email }))
  if (holders.status !== 'ok') return null
  if (holders.value.length === 0) return ''
  if (holders.value.length === 1) return holders.value[0] ?? ''
  const candidates = readModelRead(() => index?.read('personCandidatesByIds', { ids: holders.value }))
  if (candidates.status !== 'ok') return null
  const createdAt = new Map(candidates.value.map((candidate) => [candidate.id, candidate.createdAt]))
  return personSurvivorId(holders.value.map((id) => ({ id, createdAt: createdAt.get(id) || undefined })))
}
