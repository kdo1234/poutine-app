/**
 * Resolves a concept reference id against a pack's concepts, falling back to
 * `aliases` so merged/renamed ids (PLAN.md §12.3: the 49 merged v7 ids become
 * `aliases` on the page that absorbs them) still resolve. Used by the
 * Glossary view to open a term's owning concept even if the glossary was
 * built before a later content rename.
 */
import type { PackConcept } from './packTypes.ts'

export function findConceptByIdOrAlias(concepts: readonly PackConcept[], id: string): PackConcept | undefined {
  return concepts.find((concept) => concept.id === id) ?? concepts.find((concept) => concept.aliases.includes(id))
}
