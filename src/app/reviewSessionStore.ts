import { createChangeSignal } from '../domain/externalStore'
import { useSyncExternalStore } from 'react'
import {
  advanceAfterGrade,
  currentReviewCardId,
  removeCardFromSession,
  revealCurrentCard,
  reviewSessionSummary,
  reviewSessionViolation,
  startReviewSession,
  type FlashcardReviewSession,
} from '../domain/flashcardReviewSession'
import type { ReviewGrade } from '../domain/spacedRepetition'
import type { CardListRow } from '../services/readModel'
import { nowMs, pad2 } from '../domain/dateKeys'

export type ReviewSessionGrade = { cardId: string; grade: ReviewGrade }

export type ReviewSessionState = {
  session: FlashcardReviewSession | null
  cardsById: ReadonlyMap<string, CardListRow>
  startedAt: number
  ended: boolean
  /** A practice pass does not reschedule (the summary's "review the missed again"). */
  practice: boolean
  grades: readonly ReviewSessionGrade[]
  snapshots: readonly FlashcardReviewSession[]
  missedIds: readonly string[]
}

export type ReviewSessionReport = {
  reviewed: number
  counts: Record<ReviewGrade, number>
  recalledPercent: number | null
  elapsedMs: number
  missed: number
}

function emptyState(): ReviewSessionState {
  return {
    session: null,
    cardsById: new Map(),
    startedAt: 0,
    ended: false,
    practice: false,
    grades: [],
    snapshots: [],
    missedIds: [],
  }
}

let state: ReviewSessionState = emptyState()
const changes = createChangeSignal()

/** Grades and undo snapshots stay paired, and an empty session holds neither. */
export function reviewSessionStoreViolation(state: ReviewSessionState): string | null {
  if (state.grades.length !== state.snapshots.length) return 'grades and undo snapshots have different lengths'
  if (!state.session) {
    if (
      state.ended || state.practice || state.missedIds.length > 0
      // Stryker disable next-line ConditionalExpression: equivalent — grades.length === snapshots.length here, so the snapshot clause is the same check
      || state.grades.length > 0
      // Stryker disable next-line ConditionalExpression: equivalent — grades.length === snapshots.length here, so the grade clause is the same check
      || state.snapshots.length > 0
    ) {
      return 'an empty review session still holds a grade, an end, or a practice pass'
    }
    return null
  }
  return reviewSessionViolation(state.session)
}

/** The store's single writer. An illegal snapshot throws and is not stored. */
export function publishReviewSessionState(next: ReviewSessionState): void {
  const violation = reviewSessionStoreViolation(next)
  if (violation) throw new Error(`Review session store invariant: ${violation}`)
  state = next
  changes.notify()
}

function publish(next: ReviewSessionState): void {
  publishReviewSessionState(next)
}

function subscribe(listener: () => void): () => void {
  return changes.subscribe(listener)
}

function reviewSessionSnapshot(): ReviewSessionState {
  return state
}

export function resetReviewSessionStore(): void {
  publish(emptyState())
}

export function beginReviewSession(ids: readonly string[], cards: readonly CardListRow[], practice = false): void {
  publish({
    session: startReviewSession(ids),
    cardsById: new Map(cards.map((card) => [card.id, card])),
    startedAt: nowMs(),
    ended: false,
    practice,
    grades: [],
    snapshots: [],
    missedIds: [],
  })
}

export function revealReviewCard(): void {
  if (!state.session) return
  publish({ ...state, session: revealCurrentCard(state.session) })
}

/** Records the grade on the in-memory session. The panel persists unless this is a practice pass. */
export function gradeReviewSession(grade: ReviewGrade): void {
  if (!state.session) return
  const current = currentReviewCardId(state.session)
  if (!current) return
  const revealed = state.session.revealed ? state.session : revealCurrentCard(state.session)
  const session = advanceAfterGrade(revealed, grade)
  const missedIds = grade === 'again' && !state.missedIds.includes(current) ? [...state.missedIds, current] : state.missedIds
  publish({
    ...state,
    session,
    snapshots: [...state.snapshots, revealed],
    grades: [...state.grades, { cardId: current, grade }],
    missedIds,
    ended: reviewSessionSummary(session).done,
  })
}

export function endReviewSession(): void {
  if (!state.session) return
  publish({ ...state, ended: true })
}

export function dismissReviewSession(): void {
  publish(emptyState())
}

export function dropReviewCard(cardId: string): void {
  if (!state.session) return
  publish({ ...state, session: removeCardFromSession(state.session, cardId) })
}

/** Puts the previous card back on screen (revealed). Returns the grade that was undone. */
export function undoReviewSessionStep(): ReviewSessionGrade | null {
  const snapshot = state.snapshots.at(-1)
  const last = state.grades.at(-1)
  if (!snapshot || !last) return null
  const grades = state.grades.slice(0, -1)
  const missedIds = last.grade === 'again' && !grades.some((grade) => grade.cardId === last.cardId && grade.grade === 'again')
    ? state.missedIds.filter((id) => id !== last.cardId)
    : state.missedIds
  publish({ ...state, session: snapshot, snapshots: state.snapshots.slice(0, -1), grades, missedIds, ended: false })
  return last
}

export function reviewSessionReport(snapshot: ReviewSessionState = state, now = nowMs()): ReviewSessionReport {
  const counts: Record<ReviewGrade, number> = { again: 0, hard: 0, good: 0, easy: 0 }
  for (const grade of snapshot.grades) counts[grade.grade] += 1
  const reviewed = snapshot.grades.length
  return {
    reviewed,
    counts,
    recalledPercent: reviewed === 0 ? null : Math.round(((reviewed - counts.again) / reviewed) * 100),
    elapsedMs: snapshot.startedAt ? Math.max(0, now - snapshot.startedAt) : 0,
    missed: snapshot.missedIds.length,
  }
}

export function formatReviewElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`
}

export function useReviewSessionStore(): ReviewSessionState {
  return useSyncExternalStore(subscribe, reviewSessionSnapshot, reviewSessionSnapshot)
}
