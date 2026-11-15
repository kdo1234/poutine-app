/**
 * Slug <-> `study` object id conversions, and the `learnRef` format used by
 * `card.learnRef` to point at a `[[cards]]` entry in a concept's
 * frontmatter. See `docs/learn-module-design.md` §2 and §5.
 */

const SLUG_PATTERN = /^[a-z0-9-]+$/

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug)
}

/** `study_<slug without hyphens>`, e.g. "scaled-dot-product-attention" -> "study_scaleddotproductattention". */
export function studyIdForSlug(slug: string): string {
  if (!isValidSlug(slug)) throw new Error(`Invalid concept slug: "${slug}"`)
  return `study_${slug.replace(/-/g, '')}`
}

/**
 * Validates that a set of slugs maps to distinct study ids (two different
 * slugs can collide once hyphens are dropped, e.g. "ab-cde" and "abc-de"
 * both become "study_abcde"). Returns one message per collision.
 */
export function validateStudyIds(slugs: readonly string[]): string[] {
  const issues: string[] = []
  const owners = new Map<string, string>()
  for (const slug of slugs) {
    const id = studyIdForSlug(slug)
    const owner = owners.get(id)
    if (owner) {
      issues.push(`study id collision: "${slug}" and "${owner}" both map to "${id}"`)
    } else {
      owners.set(id, slug)
    }
  }
  return issues
}

export interface LearnRef {
  slug: string
  /** The `[[cards]]` entry's stable `id`. */
  cardId: string
}

const LEARN_REF_PATTERN = /^([a-z0-9-]+)#card:([a-z0-9]+(?:-[a-z0-9]+)*)$/

/** `<slug>#card:<card id>`, e.g. "softmax#card:why-subtract-max". */
export function formatLearnRef(ref: LearnRef): string {
  if (!isValidSlug(ref.slug)) throw new Error(`Invalid concept slug: "${ref.slug}"`)
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ref.cardId)) throw new Error(`Invalid card id: "${ref.cardId}"`)
  return `${ref.slug}#card:${ref.cardId}`
}

export function parseLearnRef(raw: string): LearnRef | null {
  const match = LEARN_REF_PATTERN.exec(raw)
  if (!match) return null
  return { slug: match[1] ?? '', cardId: match[2] ?? '' }
}

/** A glossary card's `learnRef` (M5): `<slug>#term:<term>:<direction>`, e.g. "bpe#term:vocabulary:forward". */
export interface TermLearnRef {
  slug: string
  term: string
  direction: 'forward' | 'reverse'
}

const TERM_LEARN_REF_PATTERN = /^([a-z0-9-]+)#term:(.+):(forward|reverse)$/

export function formatTermLearnRef(ref: TermLearnRef): string {
  if (!isValidSlug(ref.slug)) throw new Error(`Invalid concept slug: "${ref.slug}"`)
  return `${ref.slug}#term:${ref.term}:${ref.direction}`
}

export function parseTermLearnRef(raw: string): TermLearnRef | null {
  const match = TERM_LEARN_REF_PATTERN.exec(raw)
  if (!match) return null
  return { slug: match[1] ?? '', term: match[2] ?? '', direction: match[3] as TermLearnRef['direction'] }
}

/** A "What's the difference?" card's `learnRef` (PLAN.md §17 item 4): `<owner slug>#contrast:<id>`. */
export function formatContrastLearnRef(slug: string, id: string): string {
  if (!isValidSlug(slug)) throw new Error(`Invalid concept slug: "${slug}"`)
  return `${slug}#contrast:${id}`
}

const ANY_LEARN_REF_SLUG = /^([a-z0-9-]+)#./

/**
 * The owning concept's slug for any kind of `learnRef`: a `[[cards]]` index, a glossary term, or a
 * generated card (`#explain`, `#contrast:…`, `#rebuild:…`).
 */
export function learnRefSlug(raw: string | undefined | null): string | null {
  if (!raw) return null
  const slug = parseLearnRef(raw)?.slug ?? parseTermLearnRef(raw)?.slug ?? ANY_LEARN_REF_SLUG.exec(raw)?.[1] ?? null
  return slug && isValidSlug(slug) ? slug : null
}

/**
 * The Learn filter in review (design §6): a Learn card's `sourceId` is
 * `study_<slug>`, so "Learn" cards are every card whose sourceId starts
 * with that prefix. The single canonical check, so review filtering and
 * read-model queries (`CardListFilters.sourceIdPrefix`) agree.
 */
export const LEARN_CARD_SOURCE_ID_PREFIX = 'study_'

export function isLearnCardSourceId(sourceId: string | undefined | null): boolean {
  return typeof sourceId === 'string' && sourceId.startsWith(LEARN_CARD_SOURCE_ID_PREFIX)
}

/** A `learnRef` of the form `<slug>#<position>`. It is not a card id. Nothing deletes a card for having one. */
export function isPositionalLearnRef(raw: string | undefined | null): boolean {
  return typeof raw === 'string' && /^[a-z0-9-]+#\d+$/.test(raw)
}

/** A page card's `learnRef` from its page id and card id (`<page>#card:<card id>`). */
export function cardLearnRef(conceptId: string, cardId: string): string {
  return formatLearnRef({ slug: conceptId, cardId })
}
