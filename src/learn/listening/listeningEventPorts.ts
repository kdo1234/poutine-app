/**
 * The app side of `applyListeningEvents`: grades go through `cardApplyReview` exactly as
 * `FlashcardReviewPanel` does (by card id: the review owner reads the card from its file and
 * applies the card's scheduler; the read model only tells a deleted card apart), Up next (`studySetUpNext`) and the synced resume point (`studySetListened`) go
 * through the study orchestrators with the study hydrated from disk first, and activity goes to the learnday recorder. Reads use the read-model query API only.
 */
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { CardRecord, StudyRecord } from '../../domain/types'
import { type ReviewGrade } from '../../domain/spacedRepetition'
import { learnDayKey } from '../../domain/learnDayStart'
import type { ObjectRepository } from '../../services/objectRepository'
import { logRuntimeError } from '../../services/logger'
import { indexHasObject } from '../../services/readModel/indexPresence'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../../services/readModel/client/types'
import { emitLearnActivity } from '../activity/activityEvents'
import { studyIdForSlug } from '../domain/studyIds'
import type { ListeningEventPorts } from './applyListeningEvents'

export interface ListeningEventPortDeps {
  /** Read lazily: the primary vault's read-model reader and readiness at the time an event is applied. */
  workspace(): { readModel: ReadModelReader | null | undefined; workspaceReady: boolean }
  objectRepository: Pick<ObjectRepository, 'getObjectResult'>
  cardApplyReview: (cardId: string, grade: ReviewGrade, todayKey?: string) => Promise<CardRecord | null>
  studySetUpNext: (input: { slug: string; existing: StudyRecord | null; upNext: { readLater: boolean } | null }) => Promise<StudyRecord | null>
  studySetListened: (input: { slug: string; existing: StudyRecord | null; listened: { at: string; unitId: string | null; sentenceIndex: number } }) => Promise<StudyRecord | null>
}

const CONCEPT_CARD_LIMIT = 200

/**
 * Runs a render-time read-model helper against the reader (`resolveReadModelView`). Without a
 * reader the helper sees no view: its own unavailable answer (as an absent index used to give).
 */
async function readFrom<T>(readModel: ReadModelReader | null | undefined, compute: (view: ReadModelView | null) => T, fallback: T): Promise<T> {
  if (!readModel) return compute(null)
  return resolveReadModelView(readModel, compute).catch((error: unknown) => {
    // A data-path read: the screen carries on with the fallback, and the failure leaves a trace.
    logRuntimeError('learn.listening_read_model_failed', error)
    return fallback
  })
}

export function createListeningEventPorts(deps: ListeningEventPortDeps): ListeningEventPorts {
  /**
   * The study as on disk (never an unloaded blank); null when there is none;
   * `retry` when it can't be read. An absent file reads as an error (cause
   * `read`), so it counts as "none" only when the index confirms no such
   * study (READ-3, as learnObjectLookups does); otherwise a never-started
   * concept would retry forever, and an unreadable study is never replaced.
   */
  async function hydratedStudy(conceptId: string): Promise<StudyRecord | null | 'retry'> {
    const id = studyIdForSlug(conceptId)
    const hydrated = await deps.objectRepository.getObjectResult('study', id)
    if (hydrated.status === 'loaded') return hydrated.object as StudyRecord
    if (hydrated.status === 'missing') return null
    if (hydrated.cause === 'read' && (await indexHasObject(deps.workspace().readModel, 'study', id)) === false) return null
    return 'retry'
  }

  return {
    async gradeCard(cardId, grade, at) {
      const { readModel, workspaceReady } = deps.workspace()
      if (!workspaceReady) return 'retry'
      // The index may only let the grade be skipped (a card it confirms gone, READ-3); the review reads the file.
      const present = await indexHasObject(readModel, 'card', cardId)
      if (present === false) return 'missing'
      if (present === null) return 'retry'
      // The day it was answered, so a walk drained the next morning schedules from the right day.
      const answeredAt = new Date(at)
      const todayKey = Number.isNaN(answeredAt.getTime()) ? learnDayKey() : learnDayKey(answeredAt)
      return (await deps.cardApplyReview(cardId, grade, todayKey)) ? 'done' : 'retry'
    },
    async conceptCardIds(conceptId) {
      const { readModel, workspaceReady } = deps.workspace()
      if (!workspaceReady) return 'retry'
      const result = await readFrom(readModel, (view) => queryReadModelListRows(view, {
        kind: 'card',
        filters: { archive: 'active', suspended: false, sourceId: studyIdForSlug(conceptId) },
        limit: CONCEPT_CARD_LIMIT,
      }), null)
      return !result || result.error ? 'retry' : result.rows.map((row) => row.id)
    },
    async upNextOf(conceptId) {
      const { readModel, workspaceReady } = deps.workspace()
      if (!workspaceReady) return 'retry'
      const result = await readFrom(readModel, (view) => queryReadModelListRows(view, { kind: 'study', filters: { id: studyIdForSlug(conceptId), archive: 'withArchived' }, limit: 1 }), null)
      if (!result || result.error) return 'retry'
      const row = result.rows[0]
      return row?.upNextAt ? { upNextAt: row.upNextAt, readLater: row.upNextReadLater === true } : null
    },
    async setUpNext(conceptId, upNext) {
      if (!deps.workspace().workspaceReady) return 'retry'
      const existing = await hydratedStudy(conceptId)
      if (existing === 'retry') return 'retry'
      if (!existing && upNext === null) return 'done'
      return (await deps.studySetUpNext({ slug: conceptId, existing, upNext })) ? 'done' : 'retry'
    },
    async setListened(conceptId, listened) {
      if (!deps.workspace().workspaceReady) return 'retry'
      const existing = await hydratedStudy(conceptId)
      if (existing === 'retry') return 'retry'
      // Finishing a concept that was never started leaves nothing to record.
      if (!existing && listened.unitId === null) return 'done'
      return (await deps.studySetListened({ slug: conceptId, existing, listened })) ? 'done' : 'retry'
    },
    recordActivity(delta) {
      emitLearnActivity(delta)
    },
  }
}
