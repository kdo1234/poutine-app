/**
 * Pure rules for Learn's v9 memory features (PLAN.md §14.2 M3, M4, M7):
 * resolving a card back to its concept and `[[cards]]` template, the warm-up
 * pick, leeches, and per-concept recall. No I/O — callers pass read-model
 * card rows and the pack.
 */
import { averageCardRecall, cardStrengthDays, isLeechCard, type CardMemoryFields } from '../../domain/cardScheduling.ts'
import type { CardType, ConceptCard, ConceptExercise, LearnPack, PackConcept } from './packTypes.ts'
import { exerciseCardTypes } from './packTypes.ts'
import { learnRefSlug, parseLearnRef, studyIdForSlug } from './studyIds.ts'
import { rebuildIdFromLearnRef } from './rebuilds.ts'
import { compareCodePoints } from '../../domain/compareCodePoints.ts'

/** The card-row fields these rules read (a read-model `CardListRow` satisfies it). */
export interface LearnCardRowLike extends CardMemoryFields {
  id: string
  front: string
  back: string
  sourceId?: string
  cardType?: string
  learnRef?: string
  dueDate?: string
  suspended: boolean
  createdAt?: string
}

export interface LearnCardTemplate {
  concept: PackConcept | null
  /** The concept.md `[[cards]]` entry (null for glossary `term` cards and cards whose entry is gone). */
  conceptCard: ConceptCard | null
  /** For `code` / `bug` cards: the exercise the card runs. */
  exercise: ConceptExercise | null
}

/** Map `study_<id>` → concept, so a card's `sourceId` finds its concept even when its `learnRef` doesn't parse. */
export function conceptsBySourceId(pack: Pick<LearnPack, 'concepts'>): Map<string, PackConcept> {
  return new Map(pack.concepts.map((concept) => [studyIdForSlug(concept.id), concept] as const))
}

/** Resolves a Learn card row to its concept, `[[cards]]` entry and (for code/bug cards) exercise. */
export function learnCardTemplate(
  pack: Pick<LearnPack, 'concepts' | 'rebuilds'> | null | undefined,
  card: Pick<LearnCardRowLike, 'sourceId' | 'learnRef'>,
): LearnCardTemplate {
  if (!pack) return { concept: null, conceptCard: null, exercise: null }
  const slug = learnRefSlug(card.learnRef)
  const concept = (slug ? pack.concepts.find((item) => item.id === slug) : undefined)
    ?? (card.sourceId ? conceptsBySourceId(pack).get(card.sourceId) : undefined)
    ?? null
  // A rebuild card (PLAN.md §17 item 5) runs its rebuild's hidden test, like a `code` card.
  const rebuildId = rebuildIdFromLearnRef(card.learnRef)
  const rebuild = rebuildId ? pack.rebuilds?.find((item) => item.id === rebuildId) ?? null : null
  if (rebuild) {
    return { concept, conceptCard: { id: `rebuild-${rebuild.id}`, type: 'code', front: rebuild.prompt, back: rebuild.hints.join(' '), exercise: rebuild.id }, exercise: rebuild }
  }
  const ref = card.learnRef ? parseLearnRef(card.learnRef) : null
  const conceptCard = concept && ref && ref.slug === concept.id ? concept.cards.find((card) => card.id === ref.cardId) ?? null : null
  const exercise = conceptCard && exerciseCardTypes.includes(conceptCard.type) && conceptCard.exercise
    ? concept?.exercises.find((item) => item.id === conceptCard.exercise) ?? null
    : null
  return { concept, conceptCard, exercise }
}

/** Every concept id reachable through `needs` from `conceptId` (not including itself), in path order. */
export function transitiveNeeds(concepts: readonly PackConcept[], conceptId: string): string[] {
  const byId = new Map(concepts.map((concept) => [concept.id, concept] as const))
  const seen = new Set<string>()
  const stack = [...(byId.get(conceptId)?.needs ?? [])]
  while (stack.length > 0) {
    const id = stack.pop() as string
    if (seen.has(id) || id === conceptId) continue
    seen.add(id)
    stack.push(...(byId.get(id)?.needs ?? []))
  }
  return [...seen].sort((a, b) => (byId.get(a)?.order ?? 0) - (byId.get(b)?.order ?? 0))
}

/** Card types a warm-up can grade inline without Python (code / bug cards need the kernel). */
function isWarmUpEligible(cardType: string | undefined): boolean {
  return !exerciseCardTypes.includes((cardType ?? '') as CardType)
}

const WARM_UP_CARD_LIMIT = 2

/**
 * The warm-up pick (M3): up to `limit` cards from the prerequisites' cards —
 * due ones first (earliest due first), then the weakest (lowest FSRS
 * FSRS stability, then lowest ease). Suspended cards and cards
 * that need Python are skipped. Deterministic: ties break by id.
 */
export function pickWarmUpCards<T extends LearnCardRowLike>(candidates: readonly T[], todayKey: string, limit = WARM_UP_CARD_LIMIT): T[] {
  const eligible = candidates.filter((card) => !card.suspended && isWarmUpEligible(card.cardType))
  const isDue = (card: T) => !card.dueDate || card.dueDate <= todayKey
  const due = eligible
    .filter(isDue)
    .sort((a, b) => compareCodePoints(a.dueDate || '', b.dueDate || '') || compareCodePoints(a.id, b.id))
  const rest = eligible
    .filter((card) => !isDue(card))
    .sort((a, b) => cardStrengthDays(a) - cardStrengthDays(b) || compareCodePoints(a.id, b.id))
  return [...due, ...rest].slice(0, Math.max(0, limit))
}

/** Warm-up cards for `concept`: picked from the cards of every concept in its transitive `needs`. */
export function warmUpCardsForConcept<T extends LearnCardRowLike>(
  concepts: readonly PackConcept[],
  concept: Pick<PackConcept, 'id'>,
  cardsBySlug: ReadonlyMap<string, readonly T[]>,
  todayKey: string,
  limit = WARM_UP_CARD_LIMIT,
): T[] {
  const candidates = transitiveNeeds(concepts, concept.id).flatMap((slug) => cardsBySlug.get(slug) ?? [])
  return pickWarmUpCards(candidates, todayKey, limit)
}

export interface LeechRoute {
  /** The concept that owns the card — "Relearn <title>". */
  concept: PackConcept
  /** Its direct prerequisites (`needs`), in path order, to revisit if the page itself isn't enough. */
  prerequisites: PackConcept[]
}

/** For a leech (lapses ≥ 3, M4): the owning concept and its prerequisites; null for other cards. */
export function leechRoute(pack: Pick<LearnPack, 'concepts'> | null | undefined, card: LearnCardRowLike): LeechRoute | null {
  if (!pack || !isLeechCard(card)) return null
  const { concept } = learnCardTemplate(pack, card)
  if (!concept) return null
  const byId = new Map(pack.concepts.map((item) => [item.id, item] as const))
  const prerequisites = concept.needs
    .map((id) => byId.get(id))
    .filter((item): item is PackConcept => Boolean(item))
    .sort((a, b) => a.order - b.order)
  return { concept, prerequisites }
}

/** Mean recall of a concept's cards (M7's mastery gradient), or null when it has no cards yet. */
export function conceptRecall(cards: readonly CardMemoryFields[], todayKey: string): number | null {
  return averageCardRecall(cards, todayKey)
}
