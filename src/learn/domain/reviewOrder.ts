import { compareCodePoints } from '../../domain/compareCodePoints'

/**
 * Review order (PLAN.md §16.1 item 6): interleaving. Cards from the same page back to back let
 * you answer from what the previous card just reminded you of; mixing pages makes each recall
 * stand on its own and trains telling similar ideas apart. Pure; the review panel applies it.
 */

/** The page a card belongs to: the slug before `#` in its `learnRef`, or the card itself when it isn't a Learn card. */
export function reviewPageKey(card: { id: string; learnRef?: string | undefined }): string {
  const ref = card.learnRef
  if (!ref) return `card:${card.id}`
  const hash = ref.indexOf('#')
  return hash === -1 ? ref : ref.slice(0, hash)
}

/**
 * Reorders `cards` so no two in a row share a page wherever that's possible, otherwise keeping the
 * incoming order (most overdue first): each position takes the earliest remaining card whose page
 * differs from the one before it, and falls back to the earliest card when every remaining one
 * shares that page.
 */
export function interleaveByPage<T>(cards: readonly T[], pageOf: (card: T) => string): T[] {
  const remaining = [...cards]
  const out: T[] = []
  let previous: string | null = null
  while (remaining.length > 0) {
    // Picking a card whose page has the most cards left first would be optimal; earliest-different is
    // simpler, keeps due order, and only repeats a page when the tail is a single page.
    let pick = remaining.findIndex((card) => pageOf(card) !== previous)
    if (pick === -1) pick = 0
    for (const card of remaining.splice(pick, 1)) {
      out.push(card)
      previous = pageOf(card)
    }
  }
  return out
}

export interface PracticeCandidate {
  id: string
  /** The page's step on the path, or null for a card whose page isn't in the pack. */
  step: number | null
  page: string
  /** Lower = weaker recall (e.g. FSRS stability in days, or the interval). */
  strength: number
}

/**
 * A mixed-practice session (§16.1 item 6): up to `size` of the weakest cards, taken one step at a
 * time in turn (the weakest card of each step, then the next weakest of each, …) so the session
 * spans as many steps as it can, then interleaved by page.
 */
export function pickMixedPractice(candidates: readonly PracticeCandidate[], size = 10): string[] {
  const byStep = new Map<number | null, PracticeCandidate[]>()
  for (const candidate of [...candidates].sort((a, b) => a.strength - b.strength || compareCodePoints(a.id, b.id))) {
    const list = byStep.get(candidate.step) ?? []
    list.push(candidate)
    byStep.set(candidate.step, list)
  }
  // Steps whose weakest card is weakest go first in every round.
  const steps = [...byStep.entries()].sort((a, b) => (a[1][0]?.strength ?? 0) - (b[1][0]?.strength ?? 0)).map(([step]) => step)
  const picked: PracticeCandidate[] = []
  for (let round = 0; picked.length < size; round += 1) {
    let added = false
    for (const step of steps) {
      const card = byStep.get(step)?.[round]
      if (card && picked.length < size) {
        picked.push(card)
        added = true
      }
    }
    if (!added) break
  }
  return interleaveByPage(picked, (card) => card.page).map((card) => card.id)
}
