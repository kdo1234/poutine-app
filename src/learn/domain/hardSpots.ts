/**
 * Hard spots (PLAN.md §17 item 6): the pages whose cards you miss most, from your review history.
 * They tell the learner what to reread and the author which explanations to rewrite. Pure.
 *
 * A page's score counts every miss (lapse), and adds weight for cards that keep slipping (leeches,
 * ≥ `LEECH_LAPSES` misses) and for cards forgotten at their last review (FSRS `relearning`).
 */
import { LEECH_LAPSES, type CardMemoryFields } from '../../domain/cardScheduling'
import type { PackConcept } from './packTypes.ts'
import { conceptRecall } from './learnMemory.ts'

/** The card-row fields read here (a read-model `CardListRow` satisfies it). */
export interface HardSpotCard extends CardMemoryFields {
  suspended: boolean
}

export interface HardSpot {
  concept: PackConcept
  score: number
  lapses: number
  leeches: number
  forgotten: number
  /** Mean recall of the page's cards (0…1), or null. */
  recall: number | null
  /** Plain-English reason, e.g. "missed 5 times · 1 card keeps slipping". */
  reason: string
}

const HARD_SPOT_LIMIT = 8

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function hardSpots(
  concepts: readonly PackConcept[],
  cardsBySlug: ReadonlyMap<string, readonly HardSpotCard[]>,
  todayKey: string,
  limit = HARD_SPOT_LIMIT,
): HardSpot[] {
  const spots: HardSpot[] = []
  for (const concept of concepts) {
    const cards = (cardsBySlug.get(concept.id) ?? []).filter((card) => !card.suspended)
    if (cards.length === 0) continue
    const lapses = cards.reduce((sum, card) => sum + (card.lapses ?? 0), 0)
    const leeches = cards.filter((card) => (card.lapses ?? 0) >= LEECH_LAPSES).length
    const forgotten = cards.filter((card) => card.fsrsState === 'relearning').length
    const score = lapses + 2 * leeches + 2 * forgotten
    if (score === 0) continue
    const recall = conceptRecall(cards, todayKey)
    const parts = [
      lapses > 0 ? `missed ${plural(lapses, 'time', 'times')}` : '',
      leeches > 0 ? `${plural(leeches, 'card keeps', 'cards keep')} slipping` : '',
      forgotten > 0 ? `${plural(forgotten, 'card', 'cards')} forgotten last review` : '',
      recall !== null ? `recall ${Math.round(recall * 100)}%` : '',
    ].filter(Boolean)
    spots.push({ concept, score, lapses, leeches, forgotten, recall, reason: parts.join(' · ') })
  }
  return spots
    .sort((a, b) => b.score - a.score || (a.recall ?? 1) - (b.recall ?? 1) || a.concept.order - b.concept.order)
    .slice(0, limit)
}
