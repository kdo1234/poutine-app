import type { ObjectKind } from '../../domain/types'
import { deriveKindSchema, readModelStoredTitleSource, storedTitleColumn } from './schema'
import { objectReferenceLabelDateField, objectTitleConfig } from '../../domain/objectTitles'
import { ftsTableMode, sqlIdentifier, sqlScalarString as str, tableExists, type SqlConnection, type SqlParam, withSchemaSnapshot } from './sqlConnection'
import { placeholders, sqlInClause } from './sqlInList'
import { trigramMatchable, trigramMatchQuery, wordMatchQuery, type SearchTerm } from './searchQuery'
import { searchWordsMatchSelect, searchWordsTable } from './searchWords'
import { sameVaultSql, vaultScopeSql, type ReadModelDb, vaultScopeIds, vaultRowKey } from './vaultScope'
import type { DerivedJoinTable, ReadModelListKind } from './types'
import { pushToMapList } from '../../domain/mapList'
import { localDateKey } from '../../domain/dateKeys'
import { TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, TASK_ASSIGNEE_NONE_FILTER_VALUE } from '../../domain/taskListFilters'
import { taskListRules, type TaskListFilterGroup } from '../../domain/taskListRules'
import { isTeamId } from '../../domain/teams'
import { compileRuleSql } from './ruleSql'
import { queryObjectAncestorLabels } from './objectHierarchy'
import { recursiveCteDepthCap } from './recursiveCte'
import { projectSubtreeTaskCountSql } from './projectParentWalk'
import { taskAssignedToPersonSql, taskOwnedByTeamOfPersonSql, taskUnassignedSql } from './teamIndex'
import { normalizedTags } from '../../domain/taskNoteTags'
import { compareText } from '../../domain/appLocale'
import type { ListSqlClause, ListSqlContext, ListFilterDefinition } from './listSqlExtensionTypes'

/** Shared SQL fragments and value readers for the read-model list SQL (listSql.ts) and its kind extensions (listSqlExtensions.ts). */

export type ListSqlParam = string | number

/** One SQL row of a list page: its vault (selected by genericListSql) and its columns. */
export type ListPageRow = { vaultId: string; raw: Record<string, unknown> }

/** Escapes LIKE wildcards in a literal prefix (e.g. "study_" has a literal underscore) and appends the trailing `%`. */
export function likePrefixParam(prefix: string) {
  return `${prefix.replace(/[\\%_]/g, (match) => `\\${match}`)}%`
}

/** Which columns of a kind's text a search term is matched in. */
export type SearchTermColumns = {
  /** Its trigram table's columns (default: all of them). */
  trigram?: readonly string[]
  /** The word index's columns: `title`, `body`. */
  words: readonly ('title' | 'body')[]
}

/**
 * The set (one SELECT of `vault_id`, `id`) of the `kind` objects whose text matches `term`, or
 * null when no index can answer it (the term then matches nothing). Two legs, both FTS5 index
 * lookups bound through searchQuery.ts: the kind's trigram table (a substring of 3+
 * characters, any script, case and diacritics folded) and the cross-kind word index (words,
 * prefixes, phrases and stems; the only leg for a 1- or 2-character term and for a term no trigram table holds
 * covers). The set stays in SQL: materialising it into `IN (?, …)` could pass
 * SQLite's bound-variable limit on a big vault.
 */
export function searchTermMatchSet(db: ReadModelDb, kind: ReadModelListKind, term: SearchTerm, columns: SearchTermColumns): { sql: string; params: ListSqlParam[] } | null {
  const legs = [trigramLeg(db, kind, term, columns), wordsLeg(db, kind, term, columns)].filter((leg) => leg !== null)
  // One leg is the set itself; two are wrapped so the planner probes the reader's index from the set.
  return legs.length ? { sql: legs.length === 1 ? legs[0]?.sql ?? '' : `SELECT "vault_id", "id" FROM (${legs.map((leg) => leg.sql).join(' UNION ALL ')})`, params: legs.flatMap((leg) => leg.params) } : null
}

type SearchTermLeg = { sql: string; params: ListSqlParam[] }

/** The kind's trigram table as a `SELECT <select> … MATCH ?` leg of `term`, or null (see `searchTermMatchSet`). */
function trigramLeg(db: ReadModelDb, kind: ReadModelListKind, term: SearchTerm, columns: SearchTermColumns, select = 'stm."vault_id", stm."id"', scoped = true): SearchTermLeg | null {
  const fts = deriveKindSchema(kind).fts
  if (!fts || !trigramMatchable(term) || !ftsTableMode(db.conn, fts.tableName)) return null
  const trigramColumns = (columns.trigram ?? fts.columns).filter((column) => fts.columns.includes(column))
  if (!trigramColumns.length) return null
  const vaults = scoped ? vaultScopeSql(db.scope, 'stm') : null
  return {
    sql: `SELECT ${select} FROM ${sqlIdentifier(fts.tableName)} stm WHERE stm.${sqlIdentifier(fts.tableName)} MATCH ?${vaults ? ` AND ${vaults.sql}` : ''}`,
    params: [trigramMatchQuery(term, trigramColumns), ...(vaults?.params ?? [])],
  }
}

/** The word index's leg of `term` in the kind's vaults, or null (see `searchTermMatchSet`). */
function wordsLeg(db: ReadModelDb, kind: ReadModelListKind, term: SearchTerm, columns: SearchTermColumns): SearchTermLeg | null {
  const words = wordMatchQuery(term, columns.words)
  if (!words || !tableExists(db.conn, searchWordsTable)) return null
  const vaults = vaultScopeSql(db.scope, 'swk')
  return { sql: `${searchWordsMatchSelect()} AND ${vaults.sql}`, params: [words, kind, ...vaults.params] }
}

/**
 * A predicate: the `kind` object `(vaultExpr, idExpr)` names matches `term` (`searchTermMatchSet`; `0` when nothing can).
 * With `ownerRowidExpr` (the owner row's `index_rowid`, which is the trigram table's rowid) the trigram leg is an
 * integer rowid set, never a (vault, id) pair fetched from the owner table per match; the owner row's own WHERE
 * already scopes its vault.
 */
export function searchTermPredicate(db: ReadModelDb, kind: ReadModelListKind, term: SearchTerm, vaultExpr: string, idExpr: string, columns: SearchTermColumns, ownerRowidExpr?: string): { sql: string; params: ListSqlParam[] } {
  if (!ownerRowidExpr) {
    const set = searchTermMatchSet(db, kind, term, columns)
    return set ? { sql: `(${vaultExpr}, ${idExpr}) IN (${set.sql})`, params: set.params } : { sql: '0', params: [] }
  }
  const trigram = trigramLeg(db, kind, term, columns, 'stm.rowid', false)
  const words = wordsLeg(db, kind, term, columns)
  const parts = [
    ...(trigram ? [{ sql: `${ownerRowidExpr} IN (${trigram.sql})`, params: trigram.params }] : []),
    ...(words ? [{ sql: `(${vaultExpr}, ${idExpr}) IN (${words.sql})`, params: words.params }] : []),
  ]
  return parts.length ? { sql: `(${parts.map((part) => part.sql).join(' OR ')})`, params: parts.flatMap((part) => part.params) } : { sql: '0', params: [] }
}

function tableColumnExists(conn: SqlConnection, tableName: string, columnName: string) {
  try {
    return conn.all(`PRAGMA table_info(${sqlIdentifier(tableName)})`).some((row) => str(row.name) === columnName)
  } catch {
    // best-effort: an unreadable table has no such column
    return false
  }
}

function existingTable(conn: SqlConnection, tableNames: string[]) {
  return tableNames.find((tableName) => tableExists(conn, tableName))
}

export function scalarCount(conn: SqlConnection, sql: string, params: readonly SqlParam[]) {
  const row = conn.get(sql, params)
  const count = row ? Number(row.count ?? 0) : 0
  return Number.isFinite(count) ? count : 0
}

/** The derived join table of `kind`'s multi-value reference field. */
export function joinSchema(kind: ReadModelListKind, field: string): DerivedJoinTable {
  const join = deriveKindSchema(kind).joins.find((item) => item.sourceField === field)
  if (!join) throw new Error(`${kind} read-model config must define the ${field} join.`)
  return join
}

// ─── Reference previews (list rows' `{ id, name, exists }` for a referenced object) ───

export type ReferencePreview = { id: string; name: string; exists: boolean }

/**
 * The owner-table columns a kind's title is read from in SQL: its title fields, or the stored
 * `title` column of a kind titled by its markdown body (PF1: never the body itself).
 */
export function readModelTitleColumns(kind: ReadModelListKind): readonly string[] {
  return readModelStoredTitleSource(kind) ? [storedTitleColumn] : objectTitleConfig(kind).fields
}

/** The FTS columns that hold a kind's title text: its title fields, or the body a stored title is derived from (a superset prefilter). */
export function readModelTitleSourceColumns(kind: ReadModelListKind): readonly string[] {
  const source = readModelStoredTitleSource(kind)
  return source ? [source] : objectTitleConfig(kind).fields
}

/** SQL: the kind's title text from its title columns (the title config; no id fallback). */
function readModelTitleTextSql(kind: ReadModelListKind, alias: string) {
  const config = objectTitleConfig(kind)
  const columns = readModelTitleColumns(kind)
  if (config.join !== undefined) {
    const separator = `'${config.join.replaceAll("'", "''")}'`
    return `trim(${columns.map((field) => `coalesce(${alias}.${sqlIdentifier(field)}, '')`).join(` || ${separator} || `)})`
  }
  return `coalesce(${[...columns.map((field) => `nullif(${alias}.${sqlIdentifier(field)}, '')`), '\'\''].join(', ')})`
}

/** The distinct non-empty ids, in first-seen order. */
function distinctIds(ids: ReadonlyArray<string | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))]
}

/**
 * How referenced objects are labelled in list row previews (KIND-2: from their kind's title
 * config): the title text, else the reference-label date (an unnamed transcript's), else the
 * id. One query for a whole page: `refs[n]` is the referencing row's vault and the id it names.
 */
export function referencePreviewRows(db: ReadModelDb, kind: ObjectKind, refs: ReadonlyArray<{ vaultId: string; id: string | undefined }>): Array<ReferencePreview | undefined> {
  const ids = distinctIds(refs.map((ref) => ref.id))
  const table = ids.length ? existingTable(db.conn, [deriveKindSchema(kind).tableName]) : undefined
  const found = new Map<string, { title: string; date: string }>()
  if (table) {
    const dateField = objectReferenceLabelDateField(kind)
    const vaults = vaultScopeSql(db.scope, 'rp')
    const sql = `SELECT rp."vault_id", rp."id", ${readModelTitleTextSql(kind, 'rp')} AS "title"${dateField ? `, rp.${sqlIdentifier(dateField)} AS "date"` : ''} FROM ${sqlIdentifier(table)} rp WHERE ${vaults.sql} AND rp."id" IN (${placeholders(ids)})`
    for (const row of db.conn.all(sql, [...vaults.params, ...ids])) found.set(vaultRowKey(str(row.vault_id), str(row.id)), { title: str(row.title), date: str(row.date) })
  }
  return refs.map(({ vaultId, id }) => {
    if (!id) return undefined
    if (!table) return { id, name: id, exists: false }
    const row = found.get(vaultRowKey(vaultId, id))
    return { id, name: row?.title.trim() || row?.date.trim() || id, exists: row !== undefined }
  })
}

/**
 * Person previews for the people `join` links to each owner (in the owner's vault), by
 * person id: one query for a whole page, `owners[n]` the owning row's vault and id.
 */
export function personJoinPreviewRows(db: ReadModelDb, join: DerivedJoinTable, owners: ReadonlyArray<{ vaultId: string; ownerId: string }>): ReferencePreview[][] {
  const ownerIds = distinctIds(owners.map((owner) => owner.ownerId))
  const byOwner = new Map<string, ReferencePreview[]>()
  if (ownerIds.length) {
    const joinAlias = 'j'
    const personTable = existingTable(db.conn, ['person', 'people'])
    const vaults = vaultScopeSql(db.scope, joinAlias)
    const owner = `${joinAlias}.${sqlIdentifier(join.ownerColumn)}`
    const target = `${joinAlias}.${sqlIdentifier(join.targetColumn)}`
    const sql = [
      `SELECT ${joinAlias}."vault_id", ${owner} AS "ownerId", ${target} AS "personId", ${personTable ? 'pe."firstName", pe."lastName"' : '\'\' AS "firstName", \'\' AS "lastName"'}`,
      `FROM ${sqlIdentifier(join.tableName)} ${joinAlias}`,
      personTable ? `LEFT JOIN ${sqlIdentifier(personTable)} pe ON ${sameVaultSql('pe', joinAlias)} AND pe."id" = ${target}` : '',
      `WHERE ${vaults.sql} AND ${owner} IN (${placeholders(ownerIds)})`,
      // The join table's key order (owner, then person): an index seek per owner, each owner's people by id.
      `ORDER BY ${owner} ASC, ${target} ASC`,
    ].filter(Boolean).join(' ')
    for (const row of db.conn.all(sql, [...vaults.params, ...ownerIds])) {
      const id = str(row.personId)
      const name = [str(row.firstName), str(row.lastName)].filter(Boolean).join(' ').trim()
      const key = vaultRowKey(str(row.vault_id), str(row.ownerId))
      pushToMapList(byOwner, key, { id, name: name || id, exists: Boolean(name) })
    }
  }
  return owners.map(({ vaultId, ownerId }) => byOwner.get(vaultRowKey(vaultId, ownerId)) ?? [])
}

// ─── Row value readers ───

export function optStr(value: unknown) {
  const text = str(value)
  return text || undefined
}

/** NULL/'' read as absent. */
export function optNum(value: unknown) {
  return value === null || value === undefined || value === '' ? undefined : num(value)
}

export function optBool(value: unknown) {
  return value === null || value === undefined || value === '' ? undefined : bool(value)
}

export function bool(value: unknown) {
  return value === true || value === 1
}

export function num(value: unknown) {
  return typeof value === 'number' ? value : Number(value || 0)
}

export { str }

/** The one `archive` filter: 'active' and 'archived' are a clause, 'withArchived' none, and absent means active only where the caller says so. */
export function archiveFilterClause(alias: string, archive: string | undefined): { where: string; params: number[] } | undefined {
  return archive && archive !== 'withArchived' ? { where: `${alias}."archived" = ?`, params: [archive === 'archived' ? 1 : 0] } : undefined
}

/** Tasks, notes and transcripts in these projects (A4). Empty is no match (`sqlInClause`). */
export function projectIdListFilter(value: unknown, alias: string): ListSqlClause | undefined {
  if (!Array.isArray(value)) return undefined
  const ids = value.filter((id): id is string => typeof id === 'string' && id !== '')
  if (ids.length === 0) return undefined
  const clause = sqlInClause(`${alias}."projectId"`, ids)
  return { where: clause.sql, params: ids }
}

// ─── Task list rules (shared/poutine-rules/rules/task-list.yaml) ───

/** SQL: the task aliased `alias` is not done — task-list.yaml `status.notDone`. */
export function activeTaskStatusSql(alias: string) {
  const notDone = taskListRules.filters.status.notDone
  if (notDone === undefined) throw new Error('task-list.yaml has no status.notDone rule')
  const compiled = compileRuleSql(notDone, { root: 'task', kind: 'task', alias, bindings: {} })
  if (!compiled || compiled.params.length) throw new Error('task-list.yaml status.notDone must be a parameter-free predicate.')
  return compiled.sql
}

/**
 * A task-list.yaml filter group as a list filter: the value names the rule
 * (`due: overdue`), compiled to SQL with `today` bound from the filters. A
 * value the YAML does not name is no clause, or (`otherwise: 'equals'`) an
 * equality test on the column of the same name (a status not in the YAML).
 */
export function taskRuleFilter(group: TaskListFilterGroup, options: { otherwise?: 'equals' } = {}): ListFilterDefinition<'task'> {
  return (value, { alias, filters }) => {
    if (typeof value !== 'string' || !value) return undefined
    const expression = taskListRules.filters[group][value]
    if (expression === undefined) {
      return options.otherwise === 'equals' ? { where: `${alias}.${sqlIdentifier(group)} = ?`, params: [value] } : undefined
    }
    const compiled = compileRuleSql(expression, { root: 'task', kind: 'task', alias, bindings: { today: filters.today || localDateKey() } })
    return compiled ? { where: compiled.sql, params: compiled.params } : undefined
  }
}

/** Assignee filter: unassigned, my teams, "my tasks", one team, or one person. */
export const taskAssigneeFilter: ListFilterDefinition<'task'> = (value, context) => {
  const { alias, filters } = context
  if (typeof value !== 'string' || !value) return undefined
  // A session read whose vaults each have their own current user: "my tasks" / "my teams"
  // name each vault's own, one clause per vault (READ-1), in one query.
  const perVault = filters.vaultCurrentUserIds
  if (perVault && filters.currentUserId && (value === filters.currentUserId || value === TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE)) {
    const clauses = vaultScopeIds(context.db.scope).map((vaultId) => {
      // A vault named with '' has no current user: it has no "mine" rows (never another vault's person id).
      const user = Object.hasOwn(perVault, vaultId) ? perVault[vaultId] ?? '' : filters.currentUserId ?? ''
      if (!user) return null
      const clause = taskAssigneeFilter(value === filters.currentUserId ? user : value, { ...context, filters: { ...filters, currentUserId: user, vaultCurrentUserIds: undefined } })
      const vault = vaultScopeSql(vaultId, alias)
      return clause?.where ? { where: `(${vault.sql} AND ${clause.where})`, params: [...vault.params, ...(clause.params ?? [])] } : null
    }).filter((clause): clause is { where: string; params: ListSqlParam[] } => clause !== null)
    return clauses.length ? { where: `(${clauses.map((clause) => clause.where).join(' OR ')})`, params: clauses.flatMap((clause) => clause.params) } : { where: '0' }
  }
  // Unassigned = no person and no team: a team-owned task always has an owner.
  if (value === TASK_ASSIGNEE_NONE_FILTER_VALUE) return { where: taskUnassignedSql(alias) }
  if (value === TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE) {
    // "Assigned to my teams": owned by a team I belong to, at any depth.
    return filters.currentUserId
      ? { where: taskOwnedByTeamOfPersonSql(alias), params: [filters.currentUserId, filters.currentUserId] }
      : { where: '0' }
  }
  if (filters.currentUserId && value === filters.currentUserId) {
    // "My tasks": mine (also through a merged-away id of mine), my teams', or nobody's.
    return { where: `(${taskAssignedToPersonSql(alias)} OR ${taskOwnedByTeamOfPersonSql(alias)} OR ${taskUnassignedSql(alias)})`, params: [value, value, value, value] }
  }
  if (isTeamId(value)) {
    return { join: `JOIN "task_assigneeTeams" tt_filter ON ${sameVaultSql('tt_filter', alias)} AND tt_filter."taskId" = ${alias}."id" AND tt_filter."teamId" = ?`, params: [value] }
  }
  return personMemberClause(context, 'task', 'assignees', 'ta_filter', value)
}

// ─── Shared filter shapes ───

/**
 * Rows linked to the person `personId` through `kind`'s `field` join table: the person's own id,
 * or an id merged into it (a survivor's `mergedIds`, person_merged_ids), so a reference saved
 * offline before a merge synced lists under the survivor (KIND-3). A row naming both counts
 * once (UNION). Index seeks only: the join table by (vault, target), the merged ids by
 * (vault, personId).
 */
function personMemberClause<K extends ReadModelListKind>(context: ListSqlContext<K>, kind: ReadModelListKind, field: string, joinAlias: string, personId: string): ListSqlClause {
  const join = joinSchema(kind, field)
  const table = sqlIdentifier(join.tableName)
  const owner = sqlIdentifier(join.ownerColumn)
  const target = sqlIdentifier(join.targetColumn)
  const direct = vaultScopeSql(context.db.scope, `${joinAlias}_d`)
  const merged = vaultScopeSql(context.db.scope, `${joinAlias}_m`)
  return {
    join: `JOIN (SELECT ${joinAlias}_d."vault_id" AS "vault_id", ${joinAlias}_d.${owner} AS "ownerId" FROM ${table} ${joinAlias}_d WHERE ${direct.sql} AND ${joinAlias}_d.${target} = ? `
      + `UNION SELECT ${joinAlias}_j."vault_id", ${joinAlias}_j.${owner} FROM "person_merged_ids" ${joinAlias}_m JOIN ${table} ${joinAlias}_j ON ${sameVaultSql(`${joinAlias}_j`, `${joinAlias}_m`)} AND ${joinAlias}_j.${target} = ${joinAlias}_m."mergedId" WHERE ${merged.sql} AND ${joinAlias}_m."personId" = ?) ${joinAlias} `
      + `ON ${sameVaultSql(joinAlias, context.alias)} AND ${joinAlias}."ownerId" = ${context.alias}."id"`,
    params: [...direct.params, personId, ...merged.params, personId],
  }
}

export function personMemberFilter<K extends ReadModelListKind>(kind: K, field: string, joinAlias: string): ListFilterDefinition<K> {
  return (value, context) => typeof value === 'string' && value ? personMemberClause(context, kind, field, joinAlias, value) : undefined
}

/** SQL: `column` (of the row aliased `vaultAlias`'s vault) names the person bound as `?`, or an id merged into them. */
export function personOrMergedSql(column: string, vaultAlias: string, mergedAlias: string) {
  return `(${column} = ? OR EXISTS (SELECT 1 FROM "person_merged_ids" ${mergedAlias} WHERE ${sameVaultSql(mergedAlias, vaultAlias)} AND ${mergedAlias}."mergedId" = ${column} AND ${mergedAlias}."personId" = ?))`
}

/** A text filter on `expression(alias)` against the value (`>=` / `<=`), when set. */
export function boundFilter<K extends ReadModelListKind>(expression: (alias: string) => string, operator: '>=' | '<='): ListFilterDefinition<K> {
  return (value, { alias }) => typeof value === 'string' && value ? { where: `${expression(alias)} ${operator} ?`, params: [value] } : undefined
}

/** A `'yes'` toggle filter. */
export function yesFilter<K extends ReadModelListKind>(where: (context: ListSqlContext<K>) => ListSqlClause): ListFilterDefinition<K> {
  return (value, context) => value === 'yes' ? where(context) : undefined
}

/** SQL: the list's date, or the created day when the date is empty (transcripts, papers). */
/** SQL: a transcript's or paper's recorded day, coalesce(nullif(date, ''), substr(createdAt, 1, 10)): its stored `date_sort` key (schema.ts `readModelStoredSortKeys`). */
export function recordedDateSql(alias: string) {
  return `${alias}."date_sort"`
}

/** SQL: an open (not done, not archived) task aliased `taskAlias` exists where `link` holds. */
function openTaskExistsSql(taskAlias: string, link: string, options: { urgentOnly?: boolean; overdueBefore?: boolean } = {}) {
  const clauses = [link, activeTaskStatusSql(taskAlias), `(${taskAlias}."archived" = 0 OR ${taskAlias}."archived" IS NULL)`]
  if (options.urgentOnly) clauses.push(`${taskAlias}."urgent" = 1`)
  if (options.overdueBefore) clauses.push(`${taskAlias}."dueDate" IS NOT NULL AND trim(${taskAlias}."dueDate") <> '' AND ${taskAlias}."dueDate" < ?`)
  return clauses.join(' AND ')
}

/** SQL: an open task of the row aliased `ownerAlias`'s vault whose `column` names that row exists. */
export function openTaskLinkedExistsSql(taskAlias: string, column: string, ownerAlias: string, options: { urgentOnly?: boolean; overdueBefore?: boolean } = {}) {
  return `EXISTS (SELECT 1 FROM "task" ${taskAlias} WHERE ${openTaskExistsSql(taskAlias, `${sameVaultSql(taskAlias, ownerAlias)} AND ${taskAlias}.${sqlIdentifier(column)} = ${ownerAlias}."id"`, options)})`
}

// ─── Project ───

export function projectRelatedRowsExistSql(conn: SqlConnection, tableCandidates: string[], projectAlias: string) {
  const table = existingTable(conn, tableCandidates)
  if (!table) return '0'
  return `EXISTS (SELECT 1 FROM ${sqlIdentifier(table)} rel WHERE ${sameVaultSql('rel', projectAlias)} AND rel."projectId" = ${projectAlias}."id")`
}

export function projectActivityCountSql(conn: SqlConnection, projectAlias: string) {
  const transcriptTable = existingTable(conn, ['transcript', 'transcripts'])
  const linked = (alias: string) => `${sameVaultSql(alias, projectAlias)} AND ${alias}."projectId" = ${projectAlias}."id"`
  return [
    `(SELECT COUNT(*) FROM "task" t_activity WHERE ${linked('t_activity')} AND ${activeTaskStatusSql('t_activity')} AND (t_activity."archived" = 0 OR t_activity."archived" IS NULL))`,
    `(SELECT COUNT(*) FROM "note" n_activity WHERE ${linked('n_activity')} AND (n_activity."archived" = 0 OR n_activity."archived" IS NULL))`,
    transcriptTable ? `(SELECT COUNT(*) FROM ${sqlIdentifier(transcriptTable)} tr_activity WHERE ${linked('tr_activity')} AND (tr_activity."archived" = 0 OR tr_activity."archived" IS NULL))` : '0',
  ].join(' + ')
}

/** The page's distinct object ids. */
function pageIds(rows: readonly ListPageRow[]) {
  return [...new Set(rows.map((row) => str(row.raw.id)).filter(Boolean))]
}

/**
 * Counts per `(vault, key)` from one GROUP BY query (`sql` selects `vault_id`, `key`,
 * `count`), read back per page row in the row's vault.
 */
function groupedCounts(db: ReadModelDb, sql: string, params: readonly ListSqlParam[]) {
  const counts = new Map<string, number>()
  for (const row of db.conn.all(sql, params)) counts.set(vaultRowKey(str(row.vault_id), str(row.key)), num(row.count))
  return (row: ListPageRow) => counts.get(vaultRowKey(row.vaultId, str(row.raw.id))) ?? 0
}

/** A tag (any case, with or without its #) as the lower-case value its kind's tags join holds. */
function tagFilterValue(value: unknown): string {
  return typeof value === 'string' ? normalizedTags([value])[0] ?? '' : ''
}

/** Rows tagged `value`: an EXISTS on the kind's tags join (case-insensitive: the join is lower case). */
export function tagFilter(kind: ReadModelListKind) {
  return (value: unknown, { alias }: { alias: string }) => {
    const tag = tagFilterValue(value)
    if (!tag) return undefined
    const join = joinSchema(kind, 'tags')
    return { where: `EXISTS (SELECT 1 FROM ${sqlIdentifier(join.tableName)} tag_filter WHERE ${sameVaultSql('tag_filter', alias)} AND tag_filter.${sqlIdentifier(join.ownerColumn)} = ${alias}."id" AND tag_filter.${sqlIdentifier(join.targetColumn)} = ?)`, params: [tag] }
  }
}

/** Each page row's tags, sorted, from one query over the kind's tags join. */
export function pageTags(db: ReadModelDb, kind: ReadModelListKind, rows: readonly ListPageRow[]) {
  const ids = pageIds(rows)
  const tags = new Map<string, string[]>()
  if (ids.length > 0) {
    const join = joinSchema(kind, 'tags')
    const scope = vaultScopeSql(db.scope, 'tg')
    const found = db.conn.all(
      `SELECT tg."vault_id", tg.${sqlIdentifier(join.ownerColumn)} AS "key", tg.${sqlIdentifier(join.targetColumn)} AS "tag" FROM ${sqlIdentifier(join.tableName)} tg WHERE ${scope.sql} AND tg.${sqlIdentifier(join.ownerColumn)} IN (${placeholders(ids)})`,
      [...scope.params, ...ids],
    )
    for (const row of found) {
      const key = vaultRowKey(str(row.vault_id), str(row.key))
      const list = tags.get(key)
      if (list) list.push(str(row.tag))
      else tags.set(key, [str(row.tag)])
    }
  }
  // Sorted here: an ORDER BY on the tag would read the tag index instead of each owner's key.
  return rows.map((row) => ({ tags: [...(tags.get(vaultRowKey(row.vaultId, str(row.raw.id))) ?? [])].sort(compareText) }))
}

/** Project list counts for a page: open tasks, open subtasks at any depth, active subprojects,
 *  transcripts, the activity sort's sum; and each project's ancestor names (A9). */
export function projectCounts(db: ReadModelDb, rows: readonly ListPageRow[]) {
  const ids = pageIds(rows)
  const tasks = vaultScopeSql(db.scope, 't')
  const projects = vaultScopeSql(db.scope, 'p')
  const taskCount = groupedCounts(db, `SELECT t."vault_id", t."projectId" AS "key", COUNT(*) AS "count" FROM "task" t WHERE ${tasks.sql} AND t."projectId" IN (${placeholders(ids)}) AND ${activeTaskStatusSql('t')} AND (t."archived" = 0 OR t."archived" IS NULL) GROUP BY t."vault_id", t."projectId"`, [...tasks.params, ...ids])
  const subtreeTaskCount = projectSubtreeTaskCounts(db, ids)
  const subtaskCount = projectOpenSubtaskCounts(db, ids)
  // Archived children are not counted, like the task and transcript counts (A4).
  const subprojectCount = groupedCounts(db, `SELECT p."vault_id", p."parentProjectId" AS "key", COUNT(*) AS "count" FROM "project" p WHERE ${projects.sql} AND p."parentProjectId" IN (${placeholders(ids)}) AND (p."archived" = 0 OR p."archived" IS NULL) GROUP BY p."vault_id", p."parentProjectId"`, [...projects.params, ...ids])
  const linked = projectNoteAndTranscriptCounts(db, ids)
  const ancestors = queryObjectAncestorLabels(db, 'project', ids, 'name')
  return rows.map((row) => ({
    taskCount: taskCount(row),
    subtreeTaskCount: subtreeTaskCount(row),
    openSubtaskCount: subtaskCount(row),
    subprojectCount: subprojectCount(row),
    transcriptCount: linked.transcripts(row),
    activityCount: taskCount(row) + linked.notes(row) + linked.transcripts(row),
    ancestorPath: ancestors.get(vaultRowKey(row.vaultId, str(row.raw.id))) ?? [],
  }))
}

/** Open tasks on each page project and its active descendants. Archived child projects are skipped.
 *  A parent cycle stops when the walk returns to the root, and the depth cap stops every other loop. */
function projectSubtreeTaskCounts(db: ReadModelDb, ids: readonly string[]) {
  if (ids.length === 0) return () => 0
  const roots = vaultScopeSql(db.scope, 'tree_root')
  const tasks = vaultScopeSql(db.scope, 't')
  return groupedCounts(db, projectSubtreeTaskCountSql({
    rootsSql: roots.sql,
    idPlaceholders: placeholders(ids),
    childSameVault: sameVaultSql('child', 'project_tree'),
    taskSameVault: sameVaultSql('t', 'project_tree'),
    tasksSql: tasks.sql,
    activeTaskStatus: activeTaskStatusSql('t'),
    depthCap: recursiveCteDepthCap,
  }), [...roots.params, ...ids, ...tasks.params])
}

/** Open subtasks (not done, not archived) of each page project, at any depth: one recursive query,
 *  cycle-safe (a task that is its own parent, or two that point at each other, end the walk). */
function projectOpenSubtaskCounts(db: ReadModelDb, ids: readonly string[]) {
  if (!tableColumnExists(db.conn, 'task', 'parentTaskId')) return () => 0
  const roots = vaultScopeSql(db.scope, 'tree_root')
  const tasks = vaultScopeSql(db.scope, 't')
  return groupedCounts(db, [
    'WITH RECURSIVE task_tree("vault_id", "childId", "ancestorId", "projectId", "parentTaskId", "depth") AS (',
    `SELECT tree_root."vault_id", tree_root."id", tree_root."id", tree_root."projectId", tree_root."parentTaskId", 0 FROM "task" tree_root WHERE ${roots.sql}`,
    'UNION',
    'SELECT task_tree."vault_id", task_tree."childId", parent."id", parent."projectId", parent."parentTaskId", task_tree."depth" + 1',
    `FROM task_tree JOIN "task" parent ON ${sameVaultSql('parent', 'task_tree')} AND parent."id" = task_tree."parentTaskId"`,
    `WHERE task_tree."depth" < ${recursiveCteDepthCap}`,
    ')',
    'SELECT t."vault_id", task_tree."projectId" AS "key", COUNT(DISTINCT t."id") AS "count"',
    `FROM "task" t JOIN task_tree ON ${sameVaultSql('task_tree', 't')} AND task_tree."childId" = t."id"`,
    `WHERE ${tasks.sql}`,
    'AND t."parentTaskId" IS NOT NULL',
    'AND trim(t."parentTaskId") <> \'\'',
    `AND ${activeTaskStatusSql('t')}`,
    'AND (t."archived" = 0 OR t."archived" IS NULL)',
    `AND task_tree."projectId" IN (${placeholders(ids)})`,
    'GROUP BY t."vault_id", task_tree."projectId"',
  ].join(' '), [...roots.params, ...tasks.params, ...ids])
}

/** Notes and transcripts on each page project. One statement, so the page stays inside its statement cap. */
function projectNoteAndTranscriptCounts(db: ReadModelDb, ids: readonly string[]) {
  const empty = () => 0
  if (ids.length === 0) return { notes: empty, transcripts: empty }
  return withSchemaSnapshot(db.conn, () => {
    const parts: string[] = []
    const params: ListSqlParam[] = []
    const add = (part: 'n' | 'tr', table: string, alias: string) => {
      const vaults = vaultScopeSql(db.scope, alias)
      parts.push(`SELECT '${part}' AS "part", ${alias}."vault_id" AS "vault_id", ${alias}."projectId" AS "key", COUNT(*) AS "count" FROM ${sqlIdentifier(table)} ${alias} WHERE ${vaults.sql} AND ${alias}."projectId" IN (${placeholders(ids)}) AND (${alias}."archived" = 0 OR ${alias}."archived" IS NULL) GROUP BY ${alias}."vault_id", ${alias}."projectId"`)
      params.push(...vaults.params, ...ids)
    }
    const noteTable = existingTable(db.conn, ['note', 'notes'])
    if (noteTable) add('n', noteTable, 'n')
    const transcriptTable = existingTable(db.conn, ['transcript', 'transcripts'])
    if (transcriptTable && tableColumnExists(db.conn, transcriptTable, 'projectId')) add('tr', transcriptTable, 'tr')
    const notes = new Map<string, number>()
    const transcripts = new Map<string, number>()
    if (parts.length > 0) {
      for (const row of db.conn.all(parts.join(' UNION ALL '), params)) {
        const counts = str(row.part) === 'n' ? notes : transcripts
        counts.set(vaultRowKey(str(row.vault_id), str(row.key)), num(row.count))
      }
    }
    const read = (counts: Map<string, number>) => (row: ListPageRow) => counts.get(vaultRowKey(row.vaultId, str(row.raw.id))) ?? 0
    return { notes: read(notes), transcripts: read(transcripts) }
  })
}

// ─── Person ───

export function personOpenTaskExistsSql(personAlias: string, options: { urgentOnly?: boolean; overdueBefore?: boolean } = {}) {
  const assignees = joinSchema('task', 'assignees')
  const link = `${sameVaultSql('ta_person', personAlias)} AND ta_person.${sqlIdentifier(assignees.targetColumn)} = ${personAlias}."id" AND ta_person.${sqlIdentifier(assignees.ownerColumn)} = t_person."id"`
  return `EXISTS (SELECT 1 FROM ${sqlIdentifier(assignees.tableName)} ta_person JOIN "task" t_person ON ${sameVaultSql('t_person', 'ta_person')} AND t_person."id" = ta_person.${sqlIdentifier(assignees.ownerColumn)} WHERE ${openTaskExistsSql('t_person', link, options)})`
}

export function personTranscriptExistsSql(conn: SqlConnection, personAlias: string) {
  const participantJoin = existingTable(conn, ['transcript_participants'])
  if (participantJoin) return `EXISTS (SELECT 1 FROM ${sqlIdentifier(participantJoin)} tp_role WHERE ${sameVaultSql('tp_role', personAlias)} AND tp_role."personId" = ${personAlias}."id")`
  const transcriptTable = existingTable(conn, ['transcript', 'transcripts'])
  if (!transcriptTable) return '0'
  return `EXISTS (SELECT 1 FROM ${sqlIdentifier(transcriptTable)} tr_role WHERE ${sameVaultSql('tr_role', personAlias)} AND tr_role."participants" LIKE '%' || ${personAlias}."id" || '%')`
}

export function personActivityCountSql(conn: SqlConnection, personAlias: string) {
  const assignees = joinSchema('task', 'assignees')
  const notePeople = joinSchema('note', 'people')
  const projectMembers = joinSchema('project', 'members')
  const participantJoin = existingTable(conn, ['transcript_participants'])
  const transcriptTable = existingTable(conn, ['transcript', 'transcripts'])
  const personId = `${personAlias}."id"`
  const transcriptCount = participantJoin
    ? `(SELECT COUNT(*) FROM ${sqlIdentifier(participantJoin)} tp_activity WHERE ${sameVaultSql('tp_activity', personAlias)} AND tp_activity."personId" = ${personId})`
    : transcriptTable && tableColumnExists(conn, transcriptTable, 'participants')
      ? `(SELECT COUNT(*) FROM ${sqlIdentifier(transcriptTable)} tr_activity WHERE ${sameVaultSql('tr_activity', personAlias)} AND tr_activity."participants" LIKE '%' || ${personId} || '%')`
      : '0'
  return [
    `(SELECT COUNT(*) FROM ${sqlIdentifier(assignees.tableName)} ta_activity JOIN "task" t_activity ON ${sameVaultSql('t_activity', 'ta_activity')} AND t_activity."id" = ta_activity.${sqlIdentifier(assignees.ownerColumn)} WHERE ${sameVaultSql('ta_activity', personAlias)} AND ta_activity.${sqlIdentifier(assignees.targetColumn)} = ${personId} AND ${activeTaskStatusSql('t_activity')} AND (t_activity."archived" = 0 OR t_activity."archived" IS NULL))`,
    `(SELECT COUNT(*) FROM ${sqlIdentifier(notePeople.tableName)} np_activity WHERE ${sameVaultSql('np_activity', personAlias)} AND np_activity.${sqlIdentifier(notePeople.targetColumn)} = ${personId})`,
    transcriptCount,
    `(SELECT COUNT(*) FROM "project" p_activity WHERE ${sameVaultSql('p_activity', personAlias)} AND p_activity."ownerId" = ${personId})`,
    `(SELECT COUNT(*) FROM ${sqlIdentifier(projectMembers.tableName)} pm_activity WHERE ${sameVaultSql('pm_activity', personAlias)} AND pm_activity.${sqlIdentifier(projectMembers.targetColumn)} = ${personId})`,
  ].join(' + ')
}

/** Person list title, name and activity counts for a page (each person in their vault). */
export function personFields(db: ReadModelDb, rows: readonly ListPageRow[]) {
  const ids = pageIds(rows)
  const assignees = joinSchema('task', 'assignees')
  const notePeople = joinSchema('note', 'people')
  const projectMembers = joinSchema('project', 'members')
  const taskAssignees = vaultScopeSql(db.scope, 'ta')
  const notes = vaultScopeSql(db.scope, 'np')
  const owned = vaultScopeSql(db.scope, 'p')
  const members = vaultScopeSql(db.scope, 'pm')
  const inIds = `IN (${placeholders(ids)})`
  const taskCount = groupedCounts(db, [
    `SELECT ta."vault_id", ta.${sqlIdentifier(assignees.targetColumn)} AS "key", COUNT(*) AS "count" FROM ${sqlIdentifier(assignees.tableName)} ta`,
    `JOIN "task" t ON ${sameVaultSql('t', 'ta')} AND t."id" = ta.${sqlIdentifier(assignees.ownerColumn)}`,
    `WHERE ${taskAssignees.sql} AND ta.${sqlIdentifier(assignees.targetColumn)} ${inIds}`,
    `AND ${activeTaskStatusSql('t')}`,
    'AND (t."archived" = 0 OR t."archived" IS NULL)',
    `GROUP BY ta."vault_id", ta.${sqlIdentifier(assignees.targetColumn)}`,
  ].join(' '), [...taskAssignees.params, ...ids])
  const noteCount = groupedCounts(db, `SELECT np."vault_id", np.${sqlIdentifier(notePeople.targetColumn)} AS "key", COUNT(*) AS "count" FROM ${sqlIdentifier(notePeople.tableName)} np WHERE ${notes.sql} AND np.${sqlIdentifier(notePeople.targetColumn)} ${inIds} GROUP BY np."vault_id", np.${sqlIdentifier(notePeople.targetColumn)}`, [...notes.params, ...ids])
  const ownedCount = groupedCounts(db, `SELECT p."vault_id", p."ownerId" AS "key", COUNT(*) AS "count" FROM "project" p WHERE ${owned.sql} AND p."ownerId" ${inIds} GROUP BY p."vault_id", p."ownerId"`, [...owned.params, ...ids])
  const memberCount = groupedCounts(db, `SELECT pm."vault_id", pm.${sqlIdentifier(projectMembers.targetColumn)} AS "key", COUNT(*) AS "count" FROM ${sqlIdentifier(projectMembers.tableName)} pm WHERE ${members.sql} AND pm.${sqlIdentifier(projectMembers.targetColumn)} ${inIds} GROUP BY pm."vault_id", pm.${sqlIdentifier(projectMembers.targetColumn)}`, [...members.params, ...ids])
  const projectCount = groupedCounts(db, [
    'SELECT "vault_id", "personId" AS "key", COUNT(*) AS "count" FROM (',
    `SELECT p."vault_id", p."ownerId" AS "personId", p."id" FROM "project" p WHERE ${owned.sql} AND p."ownerId" ${inIds}`,
    'UNION',
    `SELECT pm."vault_id", pm.${sqlIdentifier(projectMembers.targetColumn)} AS "personId", pm.${sqlIdentifier(projectMembers.ownerColumn)} AS "id" FROM ${sqlIdentifier(projectMembers.tableName)} pm WHERE ${members.sql} AND pm.${sqlIdentifier(projectMembers.targetColumn)} ${inIds}`,
    ') GROUP BY "vault_id", "personId"',
  ].join(' '), [...owned.params, ...ids, ...members.params, ...ids])
  const transcriptCount = personTranscriptCounts(db, rows, ids)
  return rows.map((row) => {
    const id = str(row.raw.id)
    const name = [str(row.raw.firstName), str(row.raw.lastName)].filter(Boolean).join(' ').trim()
    const transcripts = transcriptCount(row)
    return {
      title: name || id,
      name: name || id,
      activityCount: taskCount(row) + noteCount(row) + transcripts + ownedCount(row) + memberCount(row),
      taskCount: taskCount(row),
      projectCount: projectCount(row),
      transcriptCount: transcripts,
    }
  })
}

function personTranscriptCounts(db: ReadModelDb, rows: readonly ListPageRow[], ids: readonly string[]): (row: ListPageRow) => number {
  const participantJoin = existingTable(db.conn, ['transcript_participants'])
  if (participantJoin) {
    const vaults = vaultScopeSql(db.scope, 'tp')
    return groupedCounts(db, `SELECT tp."vault_id", tp."personId" AS "key", COUNT(*) AS "count" FROM ${sqlIdentifier(participantJoin)} tp WHERE ${vaults.sql} AND tp."personId" IN (${placeholders(ids)}) GROUP BY tp."vault_id", tp."personId"`, [...vaults.params, ...ids])
  }
  const transcriptTable = existingTable(db.conn, ['transcript', 'transcripts'])
  if (!transcriptTable || !tableColumnExists(db.conn, transcriptTable, 'participants')) return () => 0
  // A schema without the participants join (not the derived schema): a substring count per person.
  const counts = new Map(rows.map((row) => {
    const vaults = vaultScopeSql(row.vaultId, 'tr')
    return [vaultRowKey(row.vaultId, str(row.raw.id)), scalarCount(db.conn, `SELECT COUNT(*) AS "count" FROM ${sqlIdentifier(transcriptTable)} tr WHERE ${vaults.sql} AND tr."participants" LIKE '%' || ? || '%'`, [...vaults.params, str(row.raw.id)])]
  }))
  return (row) => counts.get(vaultRowKey(row.vaultId, str(row.raw.id))) ?? 0
}

// ─── The extensions ───
