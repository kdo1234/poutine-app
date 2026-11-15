import type { CardRecord, ObjectKind, ObjectKindRecordMap } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { indexHasObject } from '../services/readModel/indexPresence'
import type { ObjectHydrationResult } from '../services/objectRepository'
import { queryReadModelListRows } from './readModelListRows'
import { logRuntimeError } from '../services/logger'

/**
 * How Learn finds the objects it writes, without scanning loaded records
 * (which miss whatever the boot or a capped list did not load):
 *
 *  - cards by key (`sourceId`, optionally `learnRef`): a bounded read-model
 *    query, then each match hydrated from its file (the read model leaves out
 *    `reviewLog`, so a list row is not a whole card to save back);
 *  - study / learnday / learnpack by their deterministic id: the file itself
 *    (the object repository caches every save, so a just-written object is
 *    found even before the index catches up).
 *
 * `'unavailable'` means the answer is unknown (no read model, a failed query,
 * an unreadable file): callers must not create or overwrite anything then.
 */
export interface LearnObjectLookups {
  cardsForSource: (sourceId: string, learnRef?: string) => Promise<CardRecord[] | 'unavailable'>
  objectById: <K extends ObjectKind>(kind: K, id: string) => Promise<ObjectKindRecordMap[K] | null | 'unavailable'>
}

type MaybeReader = ReadModelReader | null | undefined

export type LearnObjectLookupSources = {
  /** The primary vault's reader, or a getter read lazily (the current reader at lookup time). */
  readModel: MaybeReader | (() => MaybeReader)
  getObjectResult: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>
}

/** Far above any concept's card count; the query stays bounded. */
const cardsPerSourceLimit = 500

export function makeLearnObjectLookups(sources: LearnObjectLookupSources): LearnObjectLookups {
  const reader = (): MaybeReader => (typeof sources.readModel === 'function' ? sources.readModel() : sources.readModel)

  async function objectById<K extends ObjectKind>(kind: K, id: string): Promise<ObjectKindRecordMap[K] | null | 'unavailable'> {
    const result = await sources.getObjectResult(kind, id).catch((error: unknown) => { logRuntimeError('vault.learn_object_read_failed', error); return null })
    if (result?.status === 'loaded') return result.object as ObjectKindRecordMap[K]
    if (result?.status === 'missing') return null
    // A file that could not be read is usually one that does not exist yet (a first
    // install, a first activity day). It is new only when the read model confirms no
    // such object; a file that exists but is unreadable or invalid is never overwritten.
    if (result?.status === 'error' && result.cause === 'read' && await indexConfirmsAbsent(kind, id)) return null
    return 'unavailable'
  }

  /** Only a definite "not indexed" confirms absence; unknown (null) does not. */
  async function indexConfirmsAbsent(kind: ObjectKind, id: string): Promise<boolean> {
    return (await indexHasObject(reader(), kind, id)) === false
  }

  async function cardsForSource(sourceId: string, learnRef?: string): Promise<CardRecord[] | 'unavailable'> {
    if (!sourceId) return []
    const readModel = reader()
    if (!readModel) return 'unavailable'
    const result = await resolveReadModelView(readModel, (view) => queryReadModelListRows(view, {
      kind: 'card',
      filters: { archive: 'withArchived', sourceId, ...(learnRef ? { learnRef } : {}) },
      limit: cardsPerSourceLimit,
    })).catch((error: unknown) => { logRuntimeError('index.learn_cards_read_failed', error); return null })
    if (!result || result.error || result.loading) return 'unavailable'
    const cards: CardRecord[] = []
    for (const row of result.rows) {
      const card = await objectById('card', row.id)
      if (card === 'unavailable') return 'unavailable'
      if (card) cards.push(card)
    }
    return cards
  }

  return { cardsForSource, objectById }
}
