import type { CardRecord } from '../domain/types'

const pending = new Map<string, CardRecord>()
const focusBack = new Set<string>()

/** A Make-card draft that has not been written yet (L4: no file until the back exists). */
export function putPendingCard(card: CardRecord): void {
  pending.set(card.id, { ...card })
}

export function pendingCard(id: string): CardRecord | undefined {
  const card = pending.get(id)
  return card ? { ...card } : undefined
}

export function clearPendingCard(id: string): void {
  pending.delete(id)
  focusBack.delete(id)
}

export function requestCardBackFocus(id: string): void {
  focusBack.add(id)
}

/** One-shot: the card panel focuses Back after Make card opens the draft. */
export function takeCardBackFocus(id: string): boolean {
  const focus = focusBack.has(id)
  focusBack.delete(id)
  return focus
}
