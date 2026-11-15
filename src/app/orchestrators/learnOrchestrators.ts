import type { AppErrorCode } from '../../domain/appNotices'
import { trackedSave } from '../pendingSaves'
import type { CardRecord, LearndayRecord, LearnpackRecord, NoteRecord } from '../../domain/types'
import type { LearnObjectLookups } from '../learnObjectLookups'
import { makeLearnStudyOrchestrators } from './learnStudyOrchestrators'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { learndayIdFor, type LearndayCounts } from '../../learn/activity/learndayIds'
import { addCounts, dayCountsOf } from '../../learn/activity/activityLog'
import { learnpackIdFor } from '../../learn/pack/installedPacks'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { createBlankCardRecord } from '../../domain/cards'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { learnCardDraftsToCreate, type LearnCardDraft } from '../../learn/domain/learnCards'
import { studyIdForSlug } from '../../learn/domain/studyIds'
import type { ContrastEntry, GlossaryEntry, PackConcept } from '../../learn/domain/packTypes'
import { explainCardText, explainLearnRef } from '../../learn/domain/explainBack'
import { CONFUSION_NOTE_ID } from '../../learn/domain/confusionNote'
import { vaultWriteErrorEntry, type ShowAppError } from '../../services/vaultFileErrorMessage'
import { nowDate } from '../../domain/dateKeys'
import { recordWithDefaults } from '../../domain/newRecord'

/**
 * Learn card creation, cutting across the generic `card` orchestrators
 * (docs/learn-module-design.md §6). Kept separate from
 * `cardOrchestrators.ts` because it needs the Learn pack's concept shape
 * (`[[cards]]`, `learnRef`), not just a capture payload.
 *
 * Also the hand-written extension point for the generated `study`, `learnday`
 * and `learnpack` kinds (study actions live in `learnStudyOrchestrators.ts`):
 * Learn activity counts and pack installs.
 */
export interface LearnOrchestratorContext {
  workspaceReady: boolean
  /** The vault these orchestrators write. */
  vaultPath: string
  /** Existing Learn objects come from the read model / their files, never from loaded records. */
  learnObjectLookups: LearnObjectLookups
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
}

export function makeLearnOrchestrators(ctx: LearnOrchestratorContext) {
  function reportError(path: string, error: unknown, code: AppErrorCode) {
    ctx.showAppError(vaultWriteErrorEntry(path, error, code), { supersedes: 'save' })
  }

  function reportUnavailable(path: string) {
    reportError(path, null, 'learn-index-not-ready')
  }

  /** Creates and saves the `card` object for one Learn draft; null (after reporting) when the save fails. */
  async function saveDraftCard(draft: LearnCardDraft): Promise<CardRecord | null> {
    const { learnCardId } = await import('../../domain/learnCardIds')
    const card = createBlankCardRecord({
      id: learnCardId(draft.sourceId, draft.learnRef),
      front: draft.front,
      back: draft.back,
      sourceId: draft.sourceId,
      cardType: draft.cardType,
      learnRef: draft.learnRef,
      fsrsState: 'new',
    })
    const path = vaultPathForObject('card', card.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('card', card, undefined, 'orchestrator', path))
      throwIfMutationFailed(report)
      return card
    } catch (error) {
      reportError(path, error, 'card-save-failed')
      return null
    }
  }

  /**
   * Ensures every one of a concept's `[[cards]]` entries — and, when
   * `options.glossary` is given, two `term` cards per glossary entry the
   * concept owns (PLAN.md §14.2 M5), and one card per "What's the difference?" pair it owns
   * (`options.contrasts`, §17 item 4) — exists as a `card` object, creating
   * only the ones missing (idempotent: existing cards are matched by
   * `learnRef` through a read-model card query by `sourceId`, so cards that
   * are not loaded count too; nothing is created while that query can't
   * answer). Returns every card for the concept (existing + newly
   * created), so callers can find the ones to grade.
   */
  async function learnEnsureCardsForConcept(concept: PackConcept, options: { glossary?: readonly GlossaryEntry[]; contrasts?: readonly ContrastEntry[] } = {}): Promise<CardRecord[]> {
    if (!ctx.workspaceReady) return []
    const sourceId = studyIdForSlug(concept.id)
    const existing = await ctx.learnObjectLookups.cardsForSource(sourceId)
    if (existing === 'unavailable') {
      reportUnavailable(vaultPathForObject('study', sourceId))
      return []
    }
    const existingLearnRefs = new Set(existing.map((record) => record.learnRef).filter((ref): ref is string => Boolean(ref)))
    const drafts = learnCardDraftsToCreate(concept, existingLearnRefs, options.glossary ?? [], options.contrasts ?? [])

    const created: CardRecord[] = []
    for (const draft of drafts) {
      const card = await saveDraftCard(draft)
      if (card) created.push(card)
    }
    return [...existing, ...created]
  }

  /**
   * "Explain it back" (PLAN.md §16.1 item 3): creates the page's `explain` card, or updates it in place
   * with your latest explanation (one per page, `learnRef` `<slug>#explain`). Returns the saved card so
   * the caller can apply the grade.
   */
  async function learnSaveExplanation(input: { slug: string; title: string; keyPoints: readonly string[]; explanation: string }): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const sourceId = studyIdForSlug(input.slug)
    const learnRef = explainLearnRef(input.slug)
    const text = explainCardText(input.title, input.keyPoints, input.explanation)
    const matches = await ctx.learnObjectLookups.cardsForSource(sourceId, learnRef)
    if (matches === 'unavailable') {
      reportUnavailable(vaultPathForObject('study', sourceId))
      return null
    }
    const existing = matches[0]
    const { learnCardId } = await import('../../domain/learnCardIds')
    const card: CardRecord = existing
      ? { ...existing, front: text.front, back: text.back, updatedAt: nowDate().toISOString() }
      : createBlankCardRecord({
          id: learnCardId(sourceId, learnRef),
          front: text.front,
          back: text.back,
          sourceId,
          cardType: 'explain',
          learnRef,
          fsrsState: 'new',
        })
    const path = vaultPathForObject('card', card.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('card', card, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
      return card
    } catch (error) {
      reportError(path, error, 'learn-explanation-save-failed')
      return null
    }
  }

  /**
   * "This confused me" (PLAN.md §17 item 2): writes the one "Learn: confusing passages" note
   * (`note_learnconfusing`) with a new body. `existing` is the note as last loaded (null when it doesn't
   * exist yet). Returns the saved note, or null after reporting the error.
   */
  async function learnSaveConfusionNote(existing: NoteRecord | null, body: string): Promise<NoteRecord | null> {
    if (!ctx.workspaceReady) return null
    const now = nowDate().toISOString()
    const note: NoteRecord = existing
      ? { ...existing, body, updatedAt: now }
      : recordWithDefaults('note', { id: CONFUSION_NOTE_ID, body, people: [], createdAt: now, updatedAt: now, pinned: false, archived: false })
    const path = vaultPathForObject('note', note.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('note', note, existing ?? undefined, 'orchestrator', path))
      throwIfMutationFailed(report)
      return note
    } catch (error) {
      reportError(path, error, 'learn-confusing-note-save-failed')
      return null
    }
  }

  /**
   * One generated Learn card, created if it doesn't exist yet (matched by `sourceId` + `learnRef`), e.g. a
   * "Rebuild from memory" card (PLAN.md §17 item 5). Returns the existing or new card.
   */
  async function learnEnsureCard(draft: LearnCardDraft): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const matches = await ctx.learnObjectLookups.cardsForSource(draft.sourceId, draft.learnRef)
    if (matches === 'unavailable') {
      reportUnavailable(vaultPathForObject('study', draft.sourceId))
      return null
    }
    const existing = matches[0]
    if (existing) return existing
    return saveDraftCard(draft)
  }

  /**
   * Learn activity (heatmap / daily streak): adds `delta` to this device's counts for one local
   * day (one object per day per device, id from `learndayIdFor`). The increment is applied over
   * the file as it is when the write runs (`fromDisk`, compare-before-write, started over when
   * it changes), so every window and scene of this device — which share its device tag — adds
   * to the same counts and none writes its own totals over another's; a file that can't be read
   * or parsed is never written over (READ-2). Null when nothing was saved (the caller keeps the
   * delta for its next flush).
   */
  async function learndayAddCounts(date: string, device: string, delta: LearndayCounts): Promise<LearndayRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = learndayIdFor(date, device)
    const path = vaultPathForObject('learnday', id)
    const found = await ctx.learnObjectLookups.objectById('learnday', id)
    const now = nowDate()
    const added = (day: LearndayRecord | null): LearndayRecord => {
      const base = day ?? createBlankObjectRecord('learnday', { id, date, device }, now)
      return { ...base, date, device, ...addCounts(dayCountsOf(base), delta), updatedAt: now.toISOString() }
    }
    // The in-app copy until the save's read-back; the file gets the increment over what it holds.
    const existing = found === 'unavailable' ? null : found
    const saved = added(existing)
    try {
      const report = await ctx.saveObjectMutation({
        ...saveObjectRequest('learnday', saved, existing ?? undefined, 'orchestrator', path),
        fromDisk: (disk) => added(disk as LearndayRecord | null),
      })
      throwIfMutationFailed(report)
      return saved
    } catch (error) {
      reportError(path, error, 'learn-activity-save-failed')
      return null
    }
  }

  /**
   * Learn (docs/learn/pack-contract.md §6): installs a pack by writing its `learnpack` object (one per
   * pack, deterministic id), or records a newer version. The pack's content ships with the app; this
   * object is only the synced "installed" mark.
   */
  async function learnpackInstall(packId: string, version: string): Promise<LearnpackRecord | null> {
    if (!ctx.workspaceReady) return null
    const id = learnpackIdFor(packId)
    const found = await ctx.learnObjectLookups.objectById('learnpack', id)
    if (found === 'unavailable') {
      reportUnavailable(vaultPathForObject('learnpack', id))
      return null
    }
    const existing = found ?? undefined
    const now = nowDate()
    const base = existing ?? createBlankObjectRecord('learnpack', { id, packId, installedAt: now.toISOString() }, now)
    const saved: LearnpackRecord = { ...base, packId, version, archived: false, updatedAt: now.toISOString() }
    const path = vaultPathForObject('learnpack', saved.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('learnpack', saved, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
      return saved
    } catch (error) {
      reportError(path, error, 'learn-pack-install-failed')
      return null
    }
  }

  return { ...makeLearnStudyOrchestrators(ctx), learnEnsureCardsForConcept, learnSaveExplanation: trackedSave(learnSaveExplanation), learnSaveConfusionNote: trackedSave(learnSaveConfusionNote), learnEnsureCard, learndayAddCounts, learnpackInstall }
}
