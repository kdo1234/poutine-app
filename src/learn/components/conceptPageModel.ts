/**
 * Local view-model for the v8 concept page shape (PLAN.md §12.2, design
 * §10.1–§10.2), plus the pack's new top-level `glossary`/`snapshots` fields
 * (design §10.2/§10.3).
 *
 * `packTypes.ts` still carries the v7 `PackConcept`/`LearnPack` shape while
 * the pipeline lane migrates it in parallel (PLAN.md §12.6 slice 2 depends on
 * slice 1's contracts, and slice 4 — this UI slice — runs alongside it). Since
 * this UI slice can't edit `packTypes.ts` and shouldn't block on that
 * migration landing first, this file defines the v8 view model locally and a
 * small adapter, `toConceptPage`, that reads the v8 fields straight off a
 * concept when they exist (a forward-compatible read through a superset
 * type) and otherwise derives them from the current v7 fields. Once the
 * pipeline lane lands the real v8 `PackConcept`, delete `hasV8Fields`'s
 * `Partial<V8ConceptFields>` cast and the v7 fallback branch — `toConceptPage`
 * becomes a straight field copy.
 */
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import type { GlossaryTerm } from '../domain/glossary.ts'

type ConceptTier = 'core' | 'term'

export interface ConceptPageModel {
  id: string
  title: string
  year: number
  paper?: PackConcept['paper']
  cards: PackConcept['cards']
  aliases: string[]
  /** term pages may skip the worked example (design §10.1). */
  tier: ConceptTier
  /** ≤ 25 words, markdown. '' when the pack has no v8 content yet — the section doesn't render. */
  sentence: string
  /** Markdown including the literal "Breaks down where: …" aside; '' hides the section. */
  picture: string
  /** Markdown, KaTeX allowed: at most one formula followed by "In words: …", or ≤ 6 lines of code. */
  how: string
  /** Markdown; '' for term pages without one (design §10.2). */
  workedExample: string
  /** Markdown bullet list, one bullet per confusing term — also feeds the glossary. */
  nameNote: string
}

/**
 * Builds the Read tab's view model from a `PackConcept`. Every concept in the pack carries the v8
 * fields — the pack build maps any not-yet-rewritten page into them (design §10.2) — so this is a
 * straight projection.
 */
export function toConceptPage(concept: PackConcept): ConceptPageModel {
  const shared = {
    id: concept.id,
    title: concept.title,
    year: concept.year,
    paper: concept.paper,
    cards: concept.cards,
    aliases: concept.aliases,
  }

  return {
    ...shared,
    tier: concept.tier,
    sentence: concept.sentence,
    picture: concept.picture,
    how: concept.how,
    workedExample: concept.workedExample,
    nameNote: concept.nameNote,
  }
}

/**
 * The pack's v8 `glossary` field (design §10.2: `{ term, owner, line }[]`,
 * built from criticality.md §6's terminology decoder). Read defensively,
 * since `LearnPack` doesn't declare this field yet in this worktree — empty
 * until the pipeline lane's pack build emits it.
 */
export function packGlossaryTerms(pack: LearnPack): GlossaryTerm[] {
  return pack.glossary ?? []
}

/**
 * The pack's v8 `snapshots` field (design §10.2/§10.3): trained-model data
 * keyed by snapshot id (e.g. `attention`, `token-map`), read the same
 * defensive way as `packGlossaryTerms`. Consumed by `ConceptSeeTab`'s
 * `resolveSnapshot`.
 */
export function packSnapshots(pack: LearnPack): Record<string, unknown> {
  return (pack as LearnPack & { snapshots?: Record<string, unknown> }).snapshots ?? {}
}
