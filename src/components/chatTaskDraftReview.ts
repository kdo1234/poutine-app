import type { TranscriptTaskSuggestion } from '../domain/types'
import { isPoutineId } from '../domain/ids'
import { boundedCache } from '../domain/boundedCache'
import { unknownScalarText } from '../domain/unknownText'
import { poutineRuntimeLogger } from '../services/logger'
import { setVaultChatMessageCustomField } from '../services/chatVault'

/**
 * What the user did with an assistant message's extracted task drafts: the drafts still to
 * review (edits included; created and removed ones gone) and whether they dismissed the rest.
 * It is the chat's state (STORE-8): kept in the message's `metadata.custom` in the chat file,
 * so scrolling the message out of the virtualized list and back, or reopening the chat, never
 * offers a created draft again (a second task).
 */
export type ChatTaskDraftReview = {
  suggestions: TranscriptTaskSuggestion[]
  dismissed: boolean
}

/** The message's `metadata.custom` key (a chat-file-owned entry, chatVault's `vaultOwnedChatMessageCustomKeys`). */
export const chatTaskDraftReviewKey = 'task_extraction_review'

export type ChatTaskDraftReviewScope = { vaultPath: string; chatId?: string; messageId: string }

/** This window's latest review per message, ahead of the thread's copy of the message (which keeps what it loaded). */
// Y13: keyed by message, so a long session keeps the latest 200; the saved message review covers the rest.
const reviewsInWindow = boundedCache<string, ChatTaskDraftReview>(200)

function scopeKey(scope: ChatTaskDraftReviewScope) {
  return `${scope.vaultPath}\n${scope.chatId ?? ''}\n${scope.messageId}`
}

/** The suggestions of an extraction result (`task_extraction`) or of a saved review. */
export function extractedTaskSuggestions(value: unknown): TranscriptTaskSuggestion[] {
  if (!value || typeof value !== 'object') return []
  const suggestions = (value as { suggestions?: unknown }).suggestions
  if (!Array.isArray(suggestions)) return []
  return suggestions
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const suggestion = item as Record<string, unknown>
      const title = unknownScalarText(suggestion.title).trim()
      if (!title) return null
      const assignees = Array.isArray(suggestion.assignees)
        ? suggestion.assignees.map(String).filter((assignee) => isPoutineId(assignee, 'person'))
        : []
      const dueDate = typeof suggestion.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(suggestion.dueDate) ? suggestion.dueDate : undefined
      const dueDateEvidence = typeof suggestion.dueDateEvidence === 'string' && suggestion.dueDateEvidence.trim() ? suggestion.dueDateEvidence.trim() : undefined
      return {
        title,
        assignees,
        ...(dueDate ? { dueDate } : {}),
        ...(dueDateEvidence ? { dueDateEvidence } : {}),
        urgent: suggestion.urgent === true,
      } satisfies TranscriptTaskSuggestion
    })
    .filter((item): item is TranscriptTaskSuggestion => Boolean(item))
}

function savedReview(value: unknown): ChatTaskDraftReview | null {
  if (!value || typeof value !== 'object') return null
  const review = value as { suggestions?: unknown; dismissed?: unknown }
  if (!Array.isArray(review.suggestions)) return null
  return { suggestions: extractedTaskSuggestions(review), dismissed: review.dismissed === true }
}

/** The review to show: this window's latest, else the one saved in the message, else every extracted draft. */
export function chatTaskDraftReviewFor(scope: ChatTaskDraftReviewScope, saved: unknown, extracted: readonly TranscriptTaskSuggestion[]): ChatTaskDraftReview {
  return reviewsInWindow.get(scopeKey(scope)) ?? savedReview(saved) ?? { suggestions: [...extracted], dismissed: false }
}

/** Keeps the review for this window at once and saves it in the chat file. */
export async function rememberChatTaskDraftReview(scope: ChatTaskDraftReviewScope, review: ChatTaskDraftReview) {
  reviewsInWindow.set(scopeKey(scope), review)
  if (!scope.chatId) return
  try {
    await setVaultChatMessageCustomField(scope.vaultPath, scope.chatId, scope.messageId, chatTaskDraftReviewKey, review)
  } catch (error) {
    poutineRuntimeLogger.exception('chat_task_drafts.review_save_failed', error, { chatId: scope.chatId, messageId: scope.messageId })
  }
}
