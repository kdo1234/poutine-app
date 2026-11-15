import type { AppErrorCode } from '../../domain/appNotices'
import { trackedSave } from '../pendingSaves'
import type { StudyRecord } from '../../domain/types'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { studyIdForSlug } from '../../learn/domain/studyIds'
import { emitLearnActivity } from '../../learn/activity/activityEvents'
import type { LearnObjectLookups } from '../learnObjectLookups'
import { vaultWriteErrorEntry, type ShowAppError } from '../../services/vaultFileErrorMessage'
import { nowDate } from '../../domain/dateKeys'

/**
 * Learn's study actions (docs/learn-module-design.md §5): the hand-written
 * extension of the `study` kind. Everything Learn adds lives here
 * and is composed by `makeLearnOrchestrators`.
 */
export interface LearnStudyOrchestratorContext {
  workspaceReady: boolean
  /** Finds the study by its deterministic id in its file, never in loaded records. */
  learnObjectLookups: Pick<LearnObjectLookups, 'objectById'>
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
}

export function makeLearnStudyOrchestrators(ctx: LearnStudyOrchestratorContext) {
  function reportError(path: string, error: unknown, code: AppErrorCode) {
    ctx.showAppError(vaultWriteErrorEntry(path, error, code), { supersedes: 'save' })
  }

  /** Saves `saved` (over `previous`); reports a failure with `failureCode` and answers null. */
  async function persistStudy(saved: StudyRecord, previous: StudyRecord | undefined, failureCode: AppErrorCode, afterSave?: () => void): Promise<StudyRecord | null> {
    const path = vaultPathForObject('study', saved.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('study', saved, previous, 'orchestrator', path))
      throwIfMutationFailed(report)
      afterSave?.()
      return saved
    } catch (error) {
      reportError(path, error, failureCode)
      return null
    }
  }

  /** The study as on disk, null when missing; reports and returns 'unavailable' when it can't be read. */
  async function existingStudy(id: string): Promise<StudyRecord | undefined | 'unavailable'> {
    const existing = await ctx.learnObjectLookups.objectById('study', id)
    if (existing === 'unavailable') reportError(vaultPathForObject('study', id), null, 'study-record-unreadable')
    return existing ?? undefined
  }

  /**
   * "I already know this" (PLAN.md §4.6): marks the concept done and known
   * without a quick check. Cards are still created by the caller so the
   * claim gets tested through normal review.
   */
  async function studyMarkKnown(slug: string): Promise<StudyRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = studyIdForSlug(slug)
    const existing = await existingStudy(id)
    if (existing === 'unavailable') return null
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('study', { id, slug, state: 'in-progress', startedAt: now.toISOString() }, now)
    const saved: StudyRecord = { ...base, state: 'done', known: true, doneAt: now.toISOString(), updatedAt: now.toISOString() }
    return persistStudy(saved, existing, 'study-record-save-failed')
  }

  /**
   * Learn module: debounced persistence for the Run tab's notebook body. The
   * caller (ConceptRunTab) owns the debounce timing; this writes `notebook`,
   * creating the study record first if the learner hasn't started the concept yet.
   */
  async function studySaveNotebook(slug: string, notebook: string): Promise<StudyRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = studyIdForSlug(slug)
    const existing = await existingStudy(id)
    if (existing === 'unavailable') return null
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('study', { id, slug, state: 'in-progress', startedAt: now.toISOString() }, now)
    const saved: StudyRecord = { ...base, notebook, updatedAt: now.toISOString() }
    return persistStudy(saved, existing, 'study-notebook-save-failed')
  }

  /**
   * Marks a concept done (with `doneAt`) without claiming "known" (design §6). Used by
   * the quick check's "Next concept" and by project concepts whose exercises all pass.
   * Cards are created separately by the caller (`learnEnsureCardsForConcept`) first, so
   * the first quick-check grades land on cards that already exist. Idempotent.
   */
  async function studyMarkDone(slug: string): Promise<StudyRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = studyIdForSlug(slug)
    const existing = await existingStudy(id)
    if (existing === 'unavailable') return null
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('study', { id, slug, state: 'in-progress', startedAt: now.toISOString() }, now)
    if (base.state === 'done') return base
    const saved: StudyRecord = { ...base, state: 'done', doneAt: now.toISOString(), updatedAt: now.toISOString() }
    // A page finished for the first time counts toward today's Learn activity.
    return persistStudy(saved, existing, 'study-record-save-failed', () => emitLearnActivity({ pages: 1 }))
  }

  /**
   * Learn listening mode (docs/learn/listening-mode-design.md): puts a concept in Up next
   * (`upNext` given; `readLater` = nothing to listen to, read it on screen) or takes it out
   * (`upNext` null). The caller hydrates the study from disk first (`existing`, null when the file
   * is missing) so a study that isn't loaded in memory is never overwritten with a blank one; a
   * missing study is created in progress, like opening the page. Keeps the original queue time
   * when the concept is already queued. Returns the saved (or unchanged) record.
   */
  async function studySetUpNext(input: { slug: string; existing: StudyRecord | null; upNext: { readLater: boolean } | null }): Promise<StudyRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = studyIdForSlug(input.slug)
    const existing = input.existing
    const queuedAt = existing?.upNextAt || undefined
    if (input.upNext === null && !existing) return null
    if (input.upNext === null && !queuedAt && !existing?.upNextReadLater) return existing
    if (input.upNext && queuedAt && Boolean(existing?.upNextReadLater) === input.upNext.readLater) return existing
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('study', { id, slug: input.slug, state: 'in-progress', startedAt: now.toISOString() }, now)
    const { upNextAt: _previousAt, upNextReadLater: _previousReadLater, ...rest } = base
    const saved: StudyRecord = input.upNext
      ? { ...rest, upNextAt: queuedAt ?? now.toISOString(), upNextReadLater: input.upNext.readLater, updatedAt: now.toISOString() }
      : { ...rest, updatedAt: now.toISOString() }
    return persistStudy(saved, existing ?? undefined, 'study-up-next-save-failed')
  }

  /**
   * Learn listening mode (docs/learn/listening-mode-design.md, "Resume across devices"): records where
   * listening got to in this concept (`listenedAt` / `listenedUnit` / `listenedSentence`), one save.
   * The caller hydrates the study from disk first (`existing`, null when missing), as for Up next; a
   * missing study is created in progress. `unitId: null` records the concept as heard to the end (no
   * unit or sentence: nothing to resume in it). Never moves the position back: when the study already
   * holds this position or a newer one, nothing is written. Returns the saved (or unchanged) record.
   */
  async function studySetListened(input: { slug: string; existing: StudyRecord | null; listened: { at: string; unitId: string | null; sentenceIndex: number } }): Promise<StudyRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = studyIdForSlug(input.slug)
    const existing = input.existing
    const { at, unitId, sentenceIndex } = input.listened
    if (existing?.listenedAt && existing.listenedAt >= at) return existing
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('study', { id, slug: input.slug, state: 'in-progress', startedAt: now.toISOString() }, now)
    const { listenedUnit: _previousUnit, listenedSentence: _previousSentence, ...rest } = base
    const saved: StudyRecord = unitId
      ? { ...rest, listenedAt: at, listenedUnit: unitId, listenedSentence: Math.max(0, Math.floor(sentenceIndex)), updatedAt: now.toISOString() }
      : { ...rest, listenedAt: at, updatedAt: now.toISOString() }
    return persistStudy(saved, existing ?? undefined, 'study-listening-position-save-failed')
  }

  return {
    studyMarkKnown,
    studyMarkDone,
    studySaveNotebook: trackedSave(studySaveNotebook),
    studySetUpNext,
    studySetListened,
  }
}
