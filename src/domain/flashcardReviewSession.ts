/**
 * Pure state model for one flashcard review session.
 *
 * The session snapshots the due queue when it starts (card ids in due
 * order). Grading advances to the next card. A card graded `Again` relearns
 * within the session (K6): its scheduler still writes the next
 * day as its due date (both are day-based, src/domain/cardScheduling.ts), and the
 * session puts it back about `relearnGap` cards later, until it is graded
 * anything but Again. The React panel owns persistence; this model owns
 * queue/flip/summary transitions only.
 */

export interface FlashcardReviewSession {
  /** Remaining card ids, current card first. */
  queueIds: readonly string[]
  /** Whether the current card's back is revealed. */
  revealed: boolean
  /** Cards of the starting queue graded so far (a relearning card's later grades do not count again). */
  reviewedCount: number
  /** Queue size when the session started. */
  totalCount: number
  /** Cards queued again to relearn (graded Again, not yet graded otherwise). */
  relearningIds: readonly string[]
  /** Cards graded Again at least once in this session. */
  relearnedIds: readonly string[]
}

/** A card graded Again comes back after about this many cards (K6). */
export const relearnGap = 5

/** A session the transitions assume: a reveal has a card, the reviewed count stays in range, and every relearning card is still queued. */
export function reviewSessionViolation(session: FlashcardReviewSession): string | null {
  if (session.revealed && session.queueIds.length === 0) return 'a revealed review has no current card'
  if (!Number.isInteger(session.reviewedCount) || session.reviewedCount < 0 || session.reviewedCount > session.totalCount) {
    return 'reviewed count is outside the session'
  }
  const queue = new Set(session.queueIds)
  const missing = session.relearningIds.find((id) => !queue.has(id))
  if (missing) return `a relearning card is not in the queue (${missing})`
  return null
}

function settle(session: FlashcardReviewSession): FlashcardReviewSession {
  const violation = reviewSessionViolation(session)
  if (violation) throw new Error(`Review session invariant: ${violation}`)
  return session
}

export function startReviewSession(dueCardIds: readonly string[]): FlashcardReviewSession {
  const queueIds = [...new Set(dueCardIds)]
  return settle({ queueIds, revealed: false, reviewedCount: 0, totalCount: queueIds.length, relearningIds: [], relearnedIds: [] })
}

export function currentReviewCardId(session: FlashcardReviewSession): string | null {
  return session.queueIds[0] ?? null
}

export function revealCurrentCard(session: FlashcardReviewSession): FlashcardReviewSession {
  if (!currentReviewCardId(session) || session.revealed) return settle(session)
  return settle({ ...session, revealed: true })
}

/**
 * Advance past the current card after its grade has been applied. Grading
 * is only possible once the back is revealed. An `again` grade queues the card
 * again `relearnGap` cards later (at the end when fewer are left).
 */
export function advanceAfterGrade(session: FlashcardReviewSession, grade?: string): FlashcardReviewSession {
  const current = currentReviewCardId(session)
  if (!current || !session.revealed) return settle(session)
  const rest = session.queueIds.slice(1)
  const wasRelearning = session.relearningIds.includes(current)
  const relearn = grade === 'again'
  const at = Math.min(relearnGap, rest.length)
  return settle({
    ...session,
    queueIds: relearn ? [...rest.slice(0, at), current, ...rest.slice(at)] : rest,
    revealed: false,
    reviewedCount: session.reviewedCount + (wasRelearning ? 0 : 1),
    relearningIds: relearn
      ? (wasRelearning ? session.relearningIds : [...session.relearningIds, current])
      : session.relearningIds.filter((id) => id !== current),
    relearnedIds: relearn && !session.relearnedIds.includes(current) ? [...session.relearnedIds, current] : session.relearnedIds,
  })
}

/** Drop a card from the queue without grading it (deleted/suspended/edited away). */
export function removeCardFromSession(session: FlashcardReviewSession, cardId: string): FlashcardReviewSession {
  if (!session.queueIds.includes(cardId)) return settle(session)
  const wasCurrent = currentReviewCardId(session) === cardId
  return settle({
    ...session,
    queueIds: session.queueIds.filter((id) => id !== cardId),
    revealed: wasCurrent ? false : session.revealed,
    relearningIds: session.relearningIds.filter((id) => id !== cardId),
  })
}

export interface ReviewSessionSummary {
  reviewed: number
  remaining: number
  done: boolean
  /** Cards queued again to relearn now ("4 / 12 · 1 relearning"). */
  relearning: number
  /** Cards graded Again in this session (the summary's "1 relearned"). */
  relearned: number
}

export function reviewSessionSummary(session: FlashcardReviewSession): ReviewSessionSummary {
  const remaining = session.queueIds.length
  return { reviewed: session.reviewedCount, remaining, done: remaining === 0, relearning: session.relearningIds.length, relearned: session.relearnedIds.length }
}

/** The progress line: "4 / 12", plus "· 1 relearning" while cards are queued again. */
export function reviewSessionProgressLabel(session: FlashcardReviewSession): string {
  const summary = reviewSessionSummary(session)
  const position = `${Math.min(summary.reviewed + 1, session.totalCount)} / ${session.totalCount}`
  return summary.relearning > 0 ? `${position} · ${summary.relearning} relearning` : position
}
