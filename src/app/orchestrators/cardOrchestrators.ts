import { trackedSave } from '../pendingSaves'
import type { CardRecord } from '../../domain/types'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { openDraftRecord } from '../openedDrafts'
import type { ObjectEditorState, WorkspaceOpenMode } from '../types'
import { plainClickOpenMode } from '../openModeForClick'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { createBlankCardRecord } from '../../domain/cards'
import { type ReviewGrade } from '../../domain/spacedRepetition'
import { addDaysToDateKey, nowDate } from '../../domain/dateKeys'
import { lastWrongAnswerFields } from '../../learn/domain/mistakeCards'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import type { LearnObjectLookups } from '../learnObjectLookups'
import { isCardReviewLogUnreadable } from '../../domain/cardReviewLog'
import type { AppErrorCode } from '../../domain/appNotices'
import { cardReviewLogNoticeKey, cardReviewLogUnreadableNotice } from '../../domain/appNotices'
import { publishAppNotice, resolveAppNotice } from '../appNoticeStore'
import { putPendingCard, requestCardBackFocus } from '../pendingCardDrafts'
import { registerCardReviewActions, rememberCardGradeUndo, takeCardGradeUndo, type CardDraftInput } from '../cardReviewActions'
import { vaultWriteErrorEntry, type ShowAppError } from '../../services/vaultFileErrorMessage'
import { learnDayKey } from '../../domain/learnDayStart'
import { normalizedTags } from '../../domain/taskNoteTags'
import { joinVaultPath } from '../../domain/vaultPathIdentity'

export interface CardOrchestratorContext {
  workspaceReady: boolean
  /** The vault this save writes, so a delete during a save is not written back (APP-4). */
  sessionVaultId?: string
  /** The vault these orchestrators write. */
  vaultPath: string
  /** A card as its file holds it (never a read-model row, which leaves out `reviewLog`). */
  learnObjectLookups: Pick<LearnObjectLookups, 'objectById'>
  cardRecords: CardRecord[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  cardEditorState: (record: CardRecord) => ObjectEditorState
  openCardPanel: (id: string, mode?: WorkspaceOpenMode) => void
}

export type CardCapturePayload = {
  front: string
  back?: string
  sourceId?: string
  tags?: string[]
  sourceAnchor?: string
}

export function makeCardOrchestrators(ctx: CardOrchestratorContext) {
  function reportCardError(path: string, error: unknown, code: AppErrorCode) {
    ctx.showAppError(vaultWriteErrorEntry(path, error, code), { supersedes: 'save' })
  }

  function cardCreateFromButton(options: CreateOptions<'card'> = {}) {
    if (!ctx.workspaceReady) return
    const mode = options.mode
    const front = options.display?.trim() ?? ''
    const card = createBlankCardRecord()
    openDraftRecord(card, front ? { front } : {}, ctx.patchDrafts, () => ctx.openCardPanel(card.id, mode))
  }

  /**
   * Create a flashcard from a capture path (selection action or LLM
   * extraction). Persists through the shared mutation path; new cards are
   * due today so they enter the review queue immediately.
   */
  async function cardCreateFromCapture(payload: CardCapturePayload, options: { open?: boolean } = {}): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const card = createBlankCardRecord({
      front: payload.front.trim(),
      back: payload.back?.trim() ?? '',
      sourceId: payload.sourceId || undefined,
      tags: payload.tags?.length ? normalizedTags(payload.tags) : undefined,
      sourceAnchor: payload.sourceAnchor || undefined,
    })
    const path = vaultPathForObject('card', card.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('card', card, undefined, 'orchestrator', path))
      throwIfMutationFailed(report)
      if (options.open) ctx.openCardPanel(card.id)
      return card
    } catch (error) {
      reportCardError(path, error, 'card-save-failed')
      return null
    }
  }

  /**
   * Apply one graded review to the card with id `cardId`: computes the FSRS patch
   * (domain-owned, src/domain/cardScheduling.ts) and
   * persists it through the shared mutation path. The card is the one its file holds — read
   * here, and the review is applied again over the file as it is when the write runs
   * (`fromDisk`), so the rest of the card (its `reviewLog`, an edit or a sync that lands
   * meanwhile) is never overwritten. Callers pass an id, never a record: a read-model row
   * leaves fields out (READ-3, STORE-4).
   */
  async function cardApplyReview(cardId: string, grade: ReviewGrade, todayKey = learnDayKey(), wrongAnswer?: string | null): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const path = vaultPathForObject('card', cardId)
    const filePath = joinVaultPath(ctx.vaultPath, path)
    // The review scheduling math (FSRS) loads with the first review (startup bundle budget).
    const [{ scheduleCardReview }, found] = await Promise.all([
      import('../../domain/cardScheduling'),
      ctx.learnObjectLookups.objectById('card', cardId),
    ])
    if (found === 'unavailable' || found === null) {
      reportCardError(path, null, found === null ? 'card-review-card-missing' : 'card-review-card-unreadable')
      return null
    }
    rememberCardGradeUndo(found)
    // ONE instant for this review: the read card and the file as the write finds it get the same
    // log entry, so a review applied twice (a retried write) is applied once (LR6).
    const reviewedAt = nowDate()
    const updatedAt = reviewedAt.toISOString()
    const reviewed = (card: CardRecord): CardRecord => {
      const patch = scheduleCardReview(card, grade, { todayKey, reviewedAt })
      return patch ? { ...card, ...patch, ...lastWrongAnswerFields(card, wrongAnswer, updatedAt), updatedAt } : card
    }
    try {
      // An unreadable review log throws here: the review is refused, never written over it (LR7).
      const saved = reviewed(found)
      const report = await ctx.saveObjectMutation({
        ...saveObjectRequest('card', saved, found, 'orchestrator', path),
        fromDisk: (disk) => {
          if (!disk) throw new Error(`${path} no longer exists; the review was not saved.`)
          return reviewed(disk as CardRecord)
        },
      })
      throwIfMutationFailed(report)
      resolveAppNotice(cardReviewLogNoticeKey(filePath))
      return saved
    } catch (error) {
      // LR7: the unreadable log's notice carries Show Raw File, so the user can fix it.
      if (isCardReviewLogUnreadable(error)) publishAppNotice(cardReviewLogUnreadableNotice(filePath))
      else reportCardError(path, error, 'card-review-save-failed')
      return null
    }
  }

  function cardOpenDraft(input: CardDraftInput, mode?: WorkspaceOpenMode) {
    if (!ctx.workspaceReady) return
    const front = input.front.trim()
    if (!front) return
    const card = createBlankCardRecord({
      front,
      back: '',
      sourceId: input.sourceId || undefined,
      sourceAnchor: input.sourceAnchor || undefined,
      tags: input.tags?.length ? normalizedTags(input.tags) : undefined,
    })
    putPendingCard(card)
    requestCardBackFocus(card.id)
    ctx.openCardPanel(card.id, mode ?? plainClickOpenMode)
  }

  async function writeCard(previous: CardRecord, next: CardRecord): Promise<CardRecord | null> {
    const path = vaultPathForObject('card', next.id)
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('card', next, previous, 'orchestrator', path))
      throwIfMutationFailed(report)
      return next
    } catch (error) {
      reportCardError(path, error, 'card-save-failed')
      return null
    }
  }

  async function cardSetSuspended(cardId: string, suspended: boolean): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const found = await ctx.learnObjectLookups.objectById('card', cardId)
    if (found === 'unavailable' || found === null) return null
    rememberCardGradeUndo(found)
    return writeCard(found, { ...found, suspended, updatedAt: nowDate().toISOString() })
  }

  async function cardBuryUntilTomorrow(cardId: string, todayKey = learnDayKey()): Promise<CardRecord | null> {
    if (!ctx.workspaceReady) return null
    const found = await ctx.learnObjectLookups.objectById('card', cardId)
    if (found === 'unavailable' || found === null) return null
    rememberCardGradeUndo(found)
    return writeCard(found, { ...found, buriedUntil: addDaysToDateKey(todayKey, 1), updatedAt: nowDate().toISOString() })
  }

  async function undoLastCardGrade(): Promise<CardRecord | null> {
    const previous = takeCardGradeUndo()
    if (!previous || !ctx.workspaceReady) return null
    const found = await ctx.learnObjectLookups.objectById('card', previous.id)
    const base = found && found !== 'unavailable' ? found : undefined
    return writeCard(base ?? previous, { ...previous, updatedAt: previous.updatedAt })
  }


  registerCardReviewActions({
    undoGrade: undoLastCardGrade,
    suspend: (cardId) => cardSetSuspended(cardId, true),
    buryUntilTomorrow: cardBuryUntilTomorrow,
    openDraft: cardOpenDraft,
    readCard: (cardId) => ctx.learnObjectLookups.objectById('card', cardId),
  })

  return { cardCreateFromButton, cardCreateFromCapture, cardApplyReview: trackedSave(cardApplyReview) }
}
