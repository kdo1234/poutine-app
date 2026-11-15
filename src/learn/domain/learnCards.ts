/**
 * Card creation for a Learn concept (docs/learn-module-design.md §6, v9
 * §11.1). Pure mapping only — no I/O. Callers (orchestrators) are responsible
 * for the idempotency check: query existing cards for the concept's
 * `sourceId` from the read model or in-memory record set, collect their
 * `learnRef`s, and pass that set to `learnCardDraftsToCreate` so a concept's
 * cards are never duplicated across repeated "done"/"already know this"/
 * quick-check runs.
 *
 * Glossary cards (PLAN.md §14.2 M5): every glossary term owned by the concept
 * becomes two `term` cards when the concept is done — forward (term → its
 * line) and reverse (the line, with the term blanked out → the term) —
 * idempotent by `learnRef` `<slug>#term:<term>:<direction>`.
 */
import type { CardType, ContrastEntry, GlossaryEntry, PackConcept, TermCardDirection } from './packTypes.ts'
import { formatContrastLearnRef, formatLearnRef, formatTermLearnRef, studyIdForSlug } from './studyIds.ts'
import { escapeRegExp } from '../../domain/regExpEscape.ts'

export interface LearnCardDraft {
  front: string
  back: string
  sourceId: string
  cardType: CardType
  learnRef: string
}

/** Maps every `[[cards]]` entry of a concept to a card draft. `concept.id` is the slug. */
export function learnCardsForConcept(concept: Pick<PackConcept, 'id' | 'cards'>): LearnCardDraft[] {
  const sourceId = studyIdForSlug(concept.id)
  return concept.cards.map((card) => ({
    front: card.front,
    back: card.back,
    sourceId,
    cardType: card.type,
    learnRef: formatLearnRef({ slug: concept.id, cardId: card.id }),
  }))
}

const BLANK = '▢'

/**
 * The glossary line with the term blanked out, so the reverse card doesn't
 * give its answer away. A term like "encode / decode" or "token vs word" is
 * blanked part by part.
 */
export function blankTermInLine(term: string, line: string): string {
  const parts = term
    .split(/(?:(?<!\s)\s+)?(?:\/|,|\bvs\.?(?=\s))\s*/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2)
    .sort((a, b) => b.length - a.length)
  let masked = line
  for (const part of parts) {
    masked = masked.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(part)}(?![\\p{L}\\p{N}])`, 'giu'), BLANK)
  }
  return masked
}

/** The two `term` card drafts for one glossary entry. */
function termCardDrafts(entry: GlossaryEntry): LearnCardDraft[] {
  const sourceId = studyIdForSlug(entry.owner)
  const draft = (direction: TermCardDirection, front: string, back: string): LearnCardDraft => ({
    front,
    back,
    sourceId,
    cardType: 'term',
    learnRef: formatTermLearnRef({ slug: entry.owner, term: entry.term, direction }),
  })
  return [
    draft('forward', `What does “${entry.term}” mean?`, entry.line),
    draft('reverse', `Which term is this? ${blankTermInLine(entry.term, entry.line)}`, entry.term),
  ]
}

/** Every `term` card draft for the glossary entries this concept owns. */
export function glossaryCardsForConcept(concept: Pick<PackConcept, 'id'>, glossary: readonly GlossaryEntry[]): LearnCardDraft[] {
  return glossary.filter((entry) => entry.owner === concept.id).flatMap(termCardDrafts)
}

/**
 * "What's the difference?" cards (PLAN.md §17 item 4): one self-graded card per pair the concept
 * owns (the later of the pair's pages), idempotent by `learnRef` `<slug>#contrast:<id>`.
 */
export function contrastCardsForConcept(concept: Pick<PackConcept, 'id'>, contrasts: readonly ContrastEntry[]): LearnCardDraft[] {
  return contrasts
    .filter((entry) => entry.owner === concept.id)
    .map((entry) => ({
      front: entry.question,
      back: entry.answer,
      sourceId: studyIdForSlug(entry.owner),
      cardType: 'why' as const,
      learnRef: formatContrastLearnRef(entry.owner, entry.id),
    }))
}

/**
 * The subset of a concept's card drafts (its `[[cards]]`, plus its glossary
 * terms' cards when `glossary` is given) that don't already exist, given the
 * `learnRef`s of cards already created for it. Idempotent: calling this again
 * after all cards exist returns `[]`.
 */
export function learnCardDraftsToCreate(
  concept: Pick<PackConcept, 'id' | 'cards'>,
  existingLearnRefs: ReadonlySet<string>,
  glossary: readonly GlossaryEntry[] = [],
  contrasts: readonly ContrastEntry[] = [],
): LearnCardDraft[] {
  return [...learnCardsForConcept(concept), ...glossaryCardsForConcept(concept, glossary), ...contrastCardsForConcept(concept, contrasts)]
    .filter((draft) => !existingLearnRefs.has(draft.learnRef))
}
