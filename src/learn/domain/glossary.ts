import { compareText } from '../../domain/appLocale'

/**
 * Pure glossary list rules for the Learn Glossary view (PLAN.md §12.5,
 * criticality.md §6's terminology decoder — the pack's built-in `glossary`
 * field is that decoder, one entry per confusing term, design §10.2).
 * `packGlossaryTerms` in `../components/conceptPageModel.ts` extracts a
 * pack's `GlossaryTerm[]`; this file only sorts/filters the plain list.
 */

export interface GlossaryTerm {
  term: string
  /** The concept id (or alias, PLAN.md §12.3) that de-confuses this term — the Glossary view's open target. */
  owner: string
  /** One-line de-confusion. */
  line: string
}

/** Alphabetical by term, case-insensitive (so "Attention" and "bias" interleave naturally). */
export function sortedGlossary(terms: readonly GlossaryTerm[]): GlossaryTerm[] {
  return [...terms].sort((a, b) => compareText(a.term, b.term))
}

/** Case-insensitive substring match against the term itself or its de-confusion line. */
export function filterGlossary(terms: readonly GlossaryTerm[], query: string): GlossaryTerm[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return [...terms]
  return terms.filter((entry) => entry.term.toLowerCase().includes(trimmed) || entry.line.toLowerCase().includes(trimmed))
}
