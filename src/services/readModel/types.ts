import type { ObjectTitleRule } from '../../domain/objectTitleConfig'
import type { ObjectKind } from '../../domain/types'

export type ReadModelSource = 'vault-object' | 'chat-metadata'

/** One list query per object kind, plus the queries that are not `<kind>.list`. */
export type ReadModelQueryName =
  | `${ObjectKind}.list`
  | 'card.dueCount'
  | 'chat.list'
  | 'global.search'

export type ReadModelValidationSeverity = 'warning' | 'error'

export type ReadModelValidationScope =
  | { kind: 'all' }
  | { kind: 'path'; paths: string[] }
  | { kind: 'object'; objectKind: ObjectKind | 'chat'; objectIds: string[] }

export type ReadModelValidationIssue = {
  severity: ReadModelValidationSeverity
  code: string
  message: string
  kind?: ObjectKind | 'chat'
  id?: string
  path?: string
}

export type ReadModelValidationResult = {
  ok: boolean
  issues: ReadModelValidationIssue[]
}

export type ReadModelStatus = {
  vaultPath: string
  schemaVersion: number
  stale: boolean
  ready: boolean
  lastError?: string
  counters: ReadModelCounters
}

export type ReadModelCounters = {
  fallbackAttemptCount: number
  broadScanAttemptCount: number
  rebuildCount: number
  scopedReindexCount: number
}

export type ReadModelUpdateResult = {
  ok: boolean
  status: ReadModelStatus
  validation: ReadModelValidationResult
  error?: string
}

export type ReadModelQueryDiagnostics = {
  queryName: ReadModelQueryName
  durationMs: number
  rowCount: number
  explainPlan?: string[]
}

export type ReadModelGlobalSearchOptions = {
  kinds?: ReadModelListKind[]
  /** Default `relevance` (bm25 over the word index, the date breaking ties; a blank query is by date). */
  sort?: 'relevance' | 'created' | 'updated'
  direction?: 'asc' | 'desc'
  limit?: number
  offset?: number
  archive?: 'active' | 'withArchived' | 'archived'
  /** An object id the query never returns (the note a `[[` picker is open in). */
  excludeId?: string
}

/** A workspace search hit. Defined here so search-row helpers do not import `sqliteIndex`. */
export interface WorkspaceIndexSearchRow {
  kind: ObjectKind | 'chat'
  id: string
  title: string
  createdAt?: string
  updatedAt: string
  /** The object's file path, relative to its vault root. */
  path: string
  meta: string
}

export type ReadModelGlobalSearchRow = {
  kind: ReadModelListKind
  id: string
  title: string
  createdAt?: string
  updatedAt: string
  path: string
  meta: string
  /** A session read's row: the vault it came from. */
  vaultId?: string
}

export type ReadModelQueryExplainResult = {
  queryName: ReadModelQueryName
  sql: string
  params: unknown[]
  plan: string[]
}

export type ListQueryPage = {
  limit: number
  offset: number
}

export type ReadModelListFilters<K extends ReadModelListKind> = ReadModelListFiltersByKind[K]
export type ReadModelListSortField<K extends ReadModelListKind> = ReadModelListSortFieldsByKind[K]
export type ReadModelListRow<K extends ReadModelListKind> = ReadModelListRowsByKind[K]

export type ListQueryInput<K extends ReadModelListKind> = {
  kind: K
  search?: string
  filters?: Partial<ReadModelListFilters<K>>
  sort?: Array<{ field: ReadModelListSortField<K>; direction: 'asc' | 'desc' }>
  page: ListQueryPage
  includeRelatedNameMatches?: boolean
  explain?: boolean
}

export type ListQueryResult<Row> = {
  rows: Row[]
  totalCount: number
  page: ListQueryPage
  diagnostics?: ReadModelQueryDiagnostics
  error?: string
  /** No answer yet (the read-model client's first load): empty, but not an outage. */
  loading?: boolean
}

/**
 * Aggregate queries computed in SQL (COUNT/SUM/GROUP BY) over the FULL
 * filtered result, never by fetching rows (AGENTS.md: no broad in-memory
 * scans). `field`/`sum` are validated against the kind's real read-model
 * columns (plus a small per-kind allowlist of computed expressions) before
 * ever reaching SQL — see queryAggregateRollup in queries.ts.
 */
export type ReadModelAggregateOp =
  | { op: 'count' }
  | { op: 'sum'; field: string }
  | { op: 'group-by'; field: string; sum?: string }

export type ReadModelAggregateGroup = { key: string; count: number; value: number }

export type ReadModelAggregateResult =
  | { op: 'count'; value: number }
  | { op: 'sum'; field: string; value: number; skipped: number }
  | {
    op: 'group-by'
    field: string
    sum?: string
    /** Groups sorted by value descending, capped to `groupLimit - 1` when there are more (see otherCount/otherValue). */
    groups: ReadModelAggregateGroup[]
    /** Every row/value not covered by `groups`, collapsed into one "Other" bucket — 0 when nothing was capped. */
    otherCount: number
    otherValue: number
  }

type TaskListFilterOptions = {
  projectIds: string[]
  assigneeIds: string[]
}

type ReadModelListFilterOptionsByKind = {
  [K in ReadModelListKind]: K extends 'task' ? TaskListFilterOptions : Record<string, never>
}

export type ReadModelListFilterOptions<K extends ReadModelListKind> = ReadModelListFilterOptionsByKind[K]

export type ListFilterOptionsResult<Options> = {
  options: Options
  error?: string
}

type SqliteFieldStorage = 'fts-only' | 'excluded'

type SqliteFieldDateKind = 'date-only' | 'utc-instant'

/**
 * How the generic list-row mapper (listSql.ts) reads a list column into the
 * row. The default comes from the object-schema field: boolean and number
 * fields read as booleans/numbers, a required enum reads '' as its default,
 * scalar references and fields with no default (and not required) read ''/NULL
 * as absent, everything else is a string. Override it when a kind's row type
 * says otherwise:
 * - `string`: always a string ('' when empty);
 * - `optional`: '' / NULL read as absent;
 * - `title`: the row title (the display field with its title fallback);
 * - `false`: not a top-level row field (still in `fields`).
 */
type SqliteListRowValue = 'string' | 'optional' | 'title' | false

export type SqliteFieldConfig = {
  key: string
  storage?: SqliteFieldStorage
  reason?: string
  list?: boolean
  /** An indexed column that is also an equality list filter (`filters[key]`). */
  filter?: boolean
  sort?: boolean
  fts?: boolean
  dateKind?: SqliteFieldDateKind
  row?: SqliteListRowValue
}

export type SqliteIndexConfig = {
  join?: string
  columns: string[]
}

export type SqliteListRowConfig = {
  /**
   * Reference fields previewed on each list row: a scalar reference `xId`
   * adds `x: { id, name, exists }` (`ownerId` → `owner`), a join field adds
   * its previews under the field key. They are also the fields global search
   * matches by related name (project, task and person references).
   */
  relatedPreviewRows: string[]
}

/**
 * The display title of a list row and of a global-search row. The title is the
 * first non-empty of `fields` (default: the schema display field), else the
 * fallback.
 */
type SqliteTitleConfig = ObjectTitleRule

/** The list ORDER BY: pinned first, then `priorityDesc`, the requested sort, and the id. */
type SqliteListOrderConfig = {
  /** Default: updatedAt descending. */
  defaultSort?: { field: string; direction: 'asc' | 'desc' }
  /** The column a requested sort that is not sortable falls back to. Default: the default sort field. */
  fallbackField?: string
  /** Columns ordered descending right after pinned (task: urgent first). */
  priorityDesc?: string[]
}

export type SqliteGlobalSearchConfig = {
  /** Related-name fields matched by global search. Default: `listRow.relatedPreviewRows`. */
  relatedFields?: string[]
  /** The row's `meta` line: the field, falling back to the vault-relative path when `orPath`. Default: the vault-relative path (never the absolute one). */
  meta?: { field: string; orPath?: boolean }
  /** Fields of this kind another kind's global search also matches when its row references this kind (its title always). */
  matchedWhenReferenced?: string[]
}

export type SqliteReadModelKindConfig = {
  kind: ReadModelListKind
  fields: SqliteFieldConfig[]
  joins?: string[]
  indexOverrides?: SqliteIndexConfig[]
  listRow?: SqliteListRowConfig
  /** SQL alias of the owner table in list and search SQL. Default: the kind. */
  alias?: string
  title?: SqliteTitleConfig
  listOrder?: SqliteListOrderConfig
  /** Equality list filters on columns that are not `filter: true` (a composite index covers them). */
  equalityFilters?: string[]
  /** Columns the word index holds besides the title (a chat's message text). Default: the FTS columns. */
  searchColumns?: string[]
  globalSearch?: SqliteGlobalSearchConfig
}

export type DerivedColumn = {
  name: string
  sqliteType: 'TEXT' | 'INTEGER' | 'REAL'
  primaryKey?: boolean
  notNull?: boolean
  defaultSql?: string
}

export type DerivedJoinTable = {
  sourceField: string
  tableName: string
  ownerColumn: string
  targetColumn: string
  /** The kind a reference join's values name; absent on a value join (a tag list: the values are the tags). */
  targetKind?: ObjectKind
}

export type DerivedIndex = {
  name: string
  tableName: string
  /** The indexed columns after the leading `vault_id`. */
  columns: string[]
  /** Per-column order (default ascending): a list's ORDER BY index matches its directions. */
  directions?: Array<'ASC' | 'DESC'>
}

export type DerivedFtsTable = {
  tableName: string
  columns: string[]
  /**
   * The owner table the FTS5 table takes its text from (`content=`, keyed by `index_rowid`)
   * when every FTS column is an owner column: the text is stored once, in the owner row.
   * Absent when a column is `fts-only` (source `readableText`): the FTS table then holds it.
   */
  contentTable?: string
}

export type DerivedKindSchema = {
  kind: ReadModelListKind
  tableName: string
  columns: DerivedColumn[]
  joins: DerivedJoinTable[]
  fts?: DerivedFtsTable
  indexes: DerivedIndex[]
}

export type {
  PersonListFilters,
  ProjectListFilters,
  TaskListFilters,
  TranscriptListFilters,
  PaperListFilters,
  SourceListFilters,
  RoutineListFilters,
  ReportListFilters,
  CardListFilters,
  StudyListFilters,
  TeamListFilters,
  LearndayListFilters,
  LearnpackListFilters,
  PersonListRow,
  ProjectListRow,
  TaskListRow,
  NoteListRow,
  TranscriptListRow,
  PaperListRow,
  SourceListRow,
  RoutineListRow,
  ReportListRow,
  CardListRow,
  StudyListRow,
  TeamListRow,
  LearndayListRow,
  LearnpackListRow,
  ChatListFilters,
  ChatListRow,
  ReadModelListKind,
} from './kindReadModelTypes.generated'
import type { KindListFiltersByKind, KindListRowByKind, KindListSortFieldsByKind, ReadModelListKind } from './kindReadModelTypes.generated'
export type ReadModelListRowsByKind = KindListRowByKind
export type ReadModelListFiltersByKind = KindListFiltersByKind
export type ReadModelListSortFieldsByKind = KindListSortFieldsByKind
