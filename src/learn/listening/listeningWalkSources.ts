/**
 * What a walk is built from, read through the read-model query API: due Learn cards (the review
 * panel's due query), every reached Learn card grouped by concept (for a concept chapter's quiz), Up
 * next (study rows with `upNextAt`, oldest first), finished concepts (most recently finished first)
 * and the synced resume point (the study with the newest `listenedAt`, from any device).
 * Render-time helpers over a `ReadModelView`; a walk's start runs them through `resolveReadModelView`.
 */
import { FLASHCARD_REVIEW_QUEUE_LIMIT, queryDueCardRows } from '../../app/flashcardReviewModel'
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { ReadModelView } from '../../services/readModel/client/types'
import { LEARN_CARD_SOURCE_ID_PREFIX, learnRefSlug } from '../domain/studyIds'
import type { WalkCard, WalkUpNextEntry } from './buildWalk'
import type { VaultListenedPoint } from './listeningResume'
import type { ListeningUnitId } from './types'
import { pushToMapList } from '../../domain/mapList'
import { compareCodePoints } from '../../domain/compareCodePoints'

export interface ListeningWalkSources {
  dueCards: WalkCard[]
  conceptCards: Map<string, WalkCard[]>
  upNext: WalkUpNextEntry[]
  doneSlugs: Set<string>
  recentSlugs: string[]
  /** Where listening last got to on any device; null when nothing is left to resume. */
  resumePoint: VaultListenedPoint | null
  error: string
}

const CARD_LIMIT = 5000
const STUDY_LIMIT = 1000

/**
 * The synced resume point: the study listened to most recently (indexed MAX of `listenedAt` in the read
 * model). Null when none was, or when the newest one was heard to the end (no unit: nothing to resume).
 */
export function queryListenedResumePoint(readModel: ReadModelView | null | undefined): { point: VaultListenedPoint | null; error: string } {
  const latest = queryReadModelListRows(readModel, { kind: 'study', filters: { archive: 'active', listenedLatest: true }, limit: 1 })
  const row = latest.rows[0]
  if (!row?.slug || !row.listenedAt || !row.listenedUnit) return { point: null, error: latest.error ?? '' }
  return {
    point: { conceptSlug: row.slug, unitId: row.listenedUnit as ListeningUnitId, sentenceIndex: Math.max(0, row.listenedSentence ?? 0), at: row.listenedAt },
    error: latest.error ?? '',
  }
}

export function queryListeningWalkSources(readModel: ReadModelView | null | undefined, todayKey: string): ListeningWalkSources {
  const due = queryDueCardRows(readModel, todayKey, FLASHCARD_REVIEW_QUEUE_LIMIT, 'learn')
  const cards = queryReadModelListRows(readModel, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, sourceIdPrefix: LEARN_CARD_SOURCE_ID_PREFIX, reachedLearnCardsOnly: true },
    sort: [{ field: 'createdAt', direction: 'asc' }],
    limit: CARD_LIMIT,
  })
  const queued = queryReadModelListRows(readModel, {
    kind: 'study',
    filters: { archive: 'active', upNextQueued: true },
    sort: [{ field: 'upNextAt', direction: 'asc' }],
    limit: STUDY_LIMIT,
  })
  const done = queryReadModelListRows(readModel, { kind: 'study', filters: { archive: 'active', state: 'done' }, limit: STUDY_LIMIT })

  const conceptCards = new Map<string, WalkCard[]>()
  for (const row of cards.rows) {
    const conceptId = learnRefSlug(row.learnRef)
    if (!conceptId) continue
    pushToMapList(conceptCards, conceptId, { id: row.id, learnRef: row.learnRef })
  }
  const resume = queryListenedResumePoint(readModel)
  const recent = [...done.rows].sort((a, b) => compareCodePoints(b.doneAt ?? '', a.doneAt ?? ''))
  return {
    dueCards: due.rows.map((row) => ({ id: row.id, learnRef: row.learnRef })),
    conceptCards,
    upNext: queued.rows.filter((row) => row.slug && row.upNextAt).map((row) => ({ conceptId: row.slug, upNextAt: row.upNextAt!, readLater: row.upNextReadLater === true })),
    doneSlugs: new Set(done.rows.map((row) => row.slug).filter(Boolean)),
    recentSlugs: recent.map((row) => row.slug).filter(Boolean),
    resumePoint: resume.point,
    error: due.error || cards.error || queued.error || done.error || resume.error || '',
  }
}
