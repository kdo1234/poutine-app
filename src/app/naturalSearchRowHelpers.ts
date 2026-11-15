import { normalizeReferenceText } from '../domain/references'
import { addDaysToDateKey } from '../domain/dateKeys'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelListRow } from '../services/readModel'
import type { ObjectKind } from '../domain/types'
import type { ReadModelListKind } from '../services/readModel'
import type { ReadModelView } from '../services/readModel/client/types'
import type { WorkspaceSearchDirection, WorkspaceSearchSort } from '../services/sqliteIndex'
import { searchRowsFromReadModelListRows } from './readModelSearchRows'

// What a searchable kind's natural-search hook (`naturalSearch`) shares. Kept apart from
// naturalLanguageObjectSearch.ts, which imports the kind hooks: a kind's module imports these.


export type NaturalLanguageDueFilter = 'today' | 'tomorrow' | 'this-week' | 'next-week' | 'overdue' | 'no-date'

/** Resolves a person phrase ("Riley", "Riley Tan") to an id, '' when nobody (or several
 *  people) match: the one person resolver over the read model's bounded name lookups
 *  (readModelGlobalSearchRows.ts `naturalLanguagePersonResolver`). */
export type NaturalLanguagePersonResolver = (text: string) => string

export interface NaturalLanguageObjectSearchQuery {
  recognized: boolean
  kind?: ObjectKind
  text: string
  assigneeId?: string
  due?: NaturalLanguageDueFilter
  projectOwner?: 'none'
}

type NaturalPhraseContext = { resolvePerson: NaturalLanguagePersonResolver; currentUserId: string }

/** A searchable kind's own list query for a parsed phrase (its read-model rows, paged). */
type NaturalSearchRows = (parsed: NaturalLanguageObjectSearchQuery, input: ReadModelGlobalSearchInput, page: { limit: number; offset: number }) => NaturalSearchAnswer

/** What a searchable kind says about natural-language phrases. `rows`: its own list query, if a phrase runs as one. */
export type NaturalSearchSpec = {
  /** Lower first: the first kind whose pattern matches the phrase is the phrase's kind. */
  priority: number
  pattern: RegExp
  /** Fills the parsed filters, and returns the rest of the query. */
  phrases: (remainder: string, parsed: NaturalLanguageObjectSearchQuery, context: NaturalPhraseContext) => string
  rows?: NaturalSearchRows
}

export type SupportedReadModelGlobalSearchKind = ReadModelListKind

export type ReadModelGlobalSearchInput = {
  /** The read-model view the search reads through (its default scope: a vault or a session). */
  readModel: ReadModelView | null | undefined
  query: string
  kinds: readonly SupportedReadModelGlobalSearchKind[]
  archive: 'active' | 'withArchived' | 'archived'
  sort?: WorkspaceSearchSort
  direction?: WorkspaceSearchDirection
  today: string
  currentUserId?: string
  limit?: number
  offset?: number
}

export type NaturalSearchAnswer = { rows: WorkspaceIndexSearchRow[]; loading?: boolean; error?: string }

export function naturalSearchAnswer<K extends 'task' | 'note'>(kind: K, result: { rows: readonly ReadModelListRow<K>[]; loading?: boolean; error?: string }): NaturalSearchAnswer {
  if (result.loading) return { rows: [], loading: true }
  if (result.error) return { rows: [], error: result.error }
  return { rows: searchRowsFromReadModelListRows(kind, result.rows) }
}

export function taskDueFiltersForNaturalSearch(due: NaturalLanguageDueFilter | undefined, today: string) {
  if (!due) return {}
  if (due === 'today') return { due: 'today' as const }
  if (due === 'tomorrow') return { dueDate: addDaysToDateKey(today, 1) }
  if (due === 'this-week') return { dueFrom: today, dueTo: addDaysToDateKey(today, 6) }
  if (due === 'next-week') return { dueFrom: addDaysToDateKey(today, 7), dueTo: addDaysToDateKey(today, 13) }
  if (due === 'overdue') return { due: 'overdue' as const }
  if (due === 'no-date') return { due: 'none' as const }
  return {}
}

export const DUE_PATTERNS: Array<[NaturalLanguageDueFilter, RegExp]> = [
  ['this-week', /\bdue\s+(this\s+week|week)\b/i],
  ['next-week', /\bdue\s+next\s+week\b/i],
  ['today', /\bdue\s+today\b/i],
  ['tomorrow', /\bdue\s+tomorrow\b/i],
  ['overdue', /\boverdue\b/i],
  ['no-date', /\b(no\s+(due\s+)?date|without\s+(a\s+)?date|undated)\b/i],
]

export function resolvePersonId(value: string, resolvePerson: NaturalLanguagePersonResolver, currentUserId: string) {
  const normalized = normalizeReferenceText(value)
  if (!normalized) return ''
  if ((normalized === 'me' || normalized === 'i') && currentUserId) return currentUserId
  return resolvePerson(value.trim())
}
