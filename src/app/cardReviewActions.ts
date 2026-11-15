import type { WorkspaceOpenMode } from './types'
import type { CardRecord } from '../domain/types'
import { undoReviewSessionStep } from './reviewSessionStore'

export type CardDraftInput = {
  front: string
  sourceId?: string
  sourceAnchor?: string
  tags?: string[]
}

type CardReviewApi = {
  undoGrade: () => Promise<CardRecord | null>
  suspend: (cardId: string) => Promise<CardRecord | null>
  buryUntilTomorrow: (cardId: string, todayKey?: string) => Promise<CardRecord | null>
  openDraft: (input: CardDraftInput, mode?: WorkspaceOpenMode) => void
  /** The card file, including `reviewLog`. A list row leaves that out (STORE-4). */
  readCard: (cardId: string) => Promise<CardRecord | null | 'unavailable'>
}

let api: CardReviewApi | null = null
const gradeUndo: CardRecord[] = []

/** The card orchestrator installs this when the shell builds it. Panels call the functions below. */
export function registerCardReviewActions(next: CardReviewApi): () => void {
  api = next
  return () => {
    if (api === next) api = null
  }
}

/** The record as it was before the grade, suspend, or bury. Newest first. */
export function rememberCardGradeUndo(card: CardRecord): void {
  gradeUndo.unshift({ ...card })
  if (gradeUndo.length > 30) gradeUndo.pop()
}

export function takeCardGradeUndo(): CardRecord | null {
  return gradeUndo.shift() ?? null
}

export async function undoLastCardGrade(): Promise<CardRecord | null> {
  const restored = await api?.undoGrade() ?? null
  if (restored) undoReviewSessionStep()
  return restored
}

export function suspendReviewedCard(cardId: string): Promise<CardRecord | null> {
  return api?.suspend(cardId) ?? Promise.resolve(null)
}

export function buryReviewedCard(cardId: string, todayKey?: string): Promise<CardRecord | null> {
  return api?.buryUntilTomorrow(cardId, todayKey) ?? Promise.resolve(null)
}

/** Opens a draft card. Nothing is written until the back exists. */
export function openCardDraft(input: CardDraftInput, mode?: WorkspaceOpenMode): void {
  api?.openDraft(input, mode)
}

/** The stored card, so an interval preview uses the same log the review writes. */
export async function readReviewedCard(cardId: string): Promise<CardRecord | null> {
  const found = await api?.readCard(cardId)
  if (!found || found === 'unavailable') return null
  return found
}
