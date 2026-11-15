/**
 * Pure search, filter, and sort rules for the Learn Browse/Search view
 * (PLAN.md §4.7). Runs entirely over the bundled pack's `PackConcept[]` —
 * 55 items in memory, not a vault scan.
 */
import type { ConceptDomainKind, PackConcept } from './packTypes.ts'
import type { MasteryState } from './mastery.ts'
import { rankSearchMatches, type SearchMatchFields } from '../../services/readModel/searchQuery.ts'

/** Search over title, the v8 sections, aliases, paper, and code through the one search-ranking owner (X4): every term must match, title hits rank first, pack order breaks ties. */
export function searchConcepts(concepts: readonly PackConcept[], query: string): PackConcept[] {
  return rankSearchMatches(concepts, query, conceptSearchFields, (left, right) => left.order - right.order)
}

function conceptSearchFields(concept: PackConcept): SearchMatchFields {
  const body = [
    concept.sentence,
    concept.picture,
    concept.how,
    concept.workedExample,
    concept.nameNote,
    concept.aliases.join(' '),
    concept.paper?.title ?? '',
    (concept.paper?.authors ?? []).join(' '),
    concept.code.map((slice) => slice.source).join(' '),
  ].join(' ')
  return { title: concept.title, body }
}

export interface ConceptBrowseFilters {
  phase?: number
  step?: number
  status?: MasteryState
  kind?: ConceptDomainKind
  yearMin?: number
  yearMax?: number
}

/** Whether a concept matches the given filters. `status` is supplied by the caller (read-model derived, not stored on the pack). */
export function conceptMatchesFilters(concept: PackConcept, filters: ConceptBrowseFilters, status: MasteryState): boolean {
  if (filters.phase !== undefined && concept.phase !== filters.phase) return false
  if (filters.step !== undefined && concept.step !== filters.step) return false
  if (filters.status !== undefined && status !== filters.status) return false
  if (filters.kind !== undefined && concept.kind !== filters.kind) return false
  if (filters.yearMin !== undefined && concept.year < filters.yearMin) return false
  if (filters.yearMax !== undefined && concept.year > filters.yearMax) return false
  return true
}

export type ConceptBrowseSort = 'path' | 'year'

export function sortConcepts(concepts: readonly PackConcept[], sort: ConceptBrowseSort): PackConcept[] {
  const copy = [...concepts]
  if (sort === 'year') copy.sort((a, b) => a.year - b.year || a.order - b.order)
  else copy.sort((a, b) => a.order - b.order)
  return copy
}
