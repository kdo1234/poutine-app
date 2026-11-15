import { type ListPageRow, type ListSqlParam } from './listSqlHelpers'
import { type ReadModelDb } from './vaultScope'
import { type ListQueryInput, type ReadModelListFilters, type ReadModelListKind, type ReadModelListRow, type ReadModelListSortField } from './types'

export type ListSqlClause = {
  /** A WHERE predicate. */
  where?: string
  /** A JOIN (its params bind before the WHERE params). */
  join?: string
  params?: ListSqlParam[]
}


export type ListSqlContext<K extends ReadModelListKind> = {
  db: ReadModelDb
  kind: K
  alias: string
  input: ListQueryInput<K>
  filters: Partial<ReadModelListFilters<K>>
}


export type ListFilterDefinition<K extends ReadModelListKind> = (value: unknown, context: ListSqlContext<K>) => ListSqlClause | undefined


export type ListSqlExtension<K extends ReadModelListKind> = {
  /** Named filters with bespoke SQL, by filter key; a key defined here is not also a generic equality filter. */
  filters?: Partial<Record<keyof ReadModelListFilters<K> & string, ListFilterDefinition<K>>>
  /** Replaces the generic archive clause. */
  archive?: (context: ListSqlContext<K>) => ListSqlClause | undefined
  /** Reference fields (scalar or join) whose referenced object's name a list search term also matches. */
  relatedNameSearch?: string[]
  /** Sort fields that are SQL expressions rather than columns. */
  sortExpressions?: Partial<Record<ReadModelListSortField<K>, (context: ListSqlContext<K>) => string>>
  /** A sort id (`due`) mapped to the column the kind's rules name. */
  sortColumn?: (field: string) => string | undefined
  /** Date sort fields whose empty value means "due now" and sorts first (a card's dueDate); every other empty date sorts last (N12). */
  emptyDatesFirst?: string[]
  /** ORDER BY terms that come before the requested sort. Replaces pinned plus `listOrder.priorityDesc`. */
  leadingOrder?: (alias: string) => string[]
  /** Computed columns selected with each row (numbers on the row; also aggregate fields). */
  computedColumns?: Record<string, (alias: string) => string>
  /**
   * Row fields computed for a whole page (one entry per row, in order), merged over the
   * generic rows. SQL here is set-based over the page (`IN (…)` / GROUP BY), each row in its
   * own vault — never one query per row.
   */
  rowFields?: (db: ReadModelDb, rows: readonly ListPageRow[]) => Array<Record<string, unknown>>
  /** A row shape that is not an object list row at all (chat metadata): a pure mapping. */
  mapRow?: (raw: Record<string, unknown>) => ReadModelListRow<K>
  /**
   * Rows the indexed page does not select but the list must still show (A5: an archived
   * ancestor of a row on the page). One query for the page, never one per row. The raw
   * shape matches the list select, without the hidden order columns.
   */
  extraRows?: (db: ReadModelDb, input: ListQueryInput<K>, rows: readonly { id: string; parentProjectId?: string }[]) => Record<string, unknown>[]
}
