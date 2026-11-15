/**
 * Quick check (docs/learn-module-design.md §6, PLAN.md §4.4): pressing →
 * on a concept whose study isn't done (and isn't a project) opens a bottom
 * sheet with 2 of its cards. Only self-graded or typed cards are eligible,
 * so the sheet never waits for Python to start.
 */
import type { CardType, ConceptCard, PackConcept } from './packTypes.ts'
import type { MasteryState } from './mastery.ts'

/**
 * Card types eligible for the quick check (design §2.1 / §6): self-graded or auto-graded without
 * Python. v9 (§11.1) adds `why` (self-graded text) and `picture` (a bundled visual, self-graded);
 * `order` cards with `items` are put in order (`OrderCardInput`). PLAN.md §16.1 item 5 adds `predict`
 * (self-graded text). Listed in preference order: a quick check tests understanding before labels.
 */
const quickCheckCardTypes: readonly CardType[] = ['predict', 'picture', 'why', 'shape', 'order', 'formula', 'fact', 'name']

function isQuickCheckEligible(cardType: CardType): boolean {
  return (quickCheckCardTypes as readonly string[]).includes(cardType)
}

export interface QuickCheckCard {
  /** Index into `concept.cards` — used to build the card's `learnRef` once created. */
  index: number
  card: ConceptCard
}

/**
 * Deterministic choice: the two eligible cards whose types come first in `quickCheckCardTypes`
 * (predict and picture before name), ties broken by frontmatter order, shown in that order.
 */
export function quickCheckCardsForConcept(concept: Pick<PackConcept, 'cards'>): QuickCheckCard[] {
  const rank = (type: CardType) => quickCheckCardTypes.indexOf(type)
  return concept.cards
    .map((card, index) => ({ index, card }))
    .filter(({ card }) => isQuickCheckEligible(card.type))
    .sort((a, b) => rank(a.card.type) - rank(b.card.type) || a.index - b.index)
    .slice(0, 2)
}

/**
 * Whether pressing → on `concept` (currently at mastery `status`) should
 * open the quick-check sheet instead of navigating straight to the next
 * concept. Project concepts are done when their notebook's hidden tests
 * pass, not via a quick check (PLAN.md §2.4), and a concept that's already
 * done/mastered never needs one again.
 */
export function conceptNeedsQuickCheck(concept: Pick<PackConcept, 'kind'>, status: MasteryState): boolean {
  if (concept.kind === 'project') return false
  return status !== 'done' && status !== 'mastered'
}

/** Collapse runs of whitespace and trim, for `shape` answer comparison (design §2.1: "compared exactly after whitespace normalization"). */
export function normalizeShapeAnswer(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

export function shapeAnswerIsCorrect(input: string, expected: string): boolean {
  return normalizeShapeAnswer(input) === normalizeShapeAnswer(expected)
}
