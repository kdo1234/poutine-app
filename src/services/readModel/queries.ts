import { readModelStatus } from './debug'
import { readModelConfigForKind, readModelKindConfigs } from './config'
import { genericListRows, genericListSql, genericListWhere, listComputedColumnSql, listSqlAlias, readModelTitleSql, type ListSqlQuery } from './listSql'
import { listSqlExtensionForKind } from './listSqlExtensions'
import { archiveFilterClause, joinSchema, num, optStr, readModelTitleSourceColumns, scalarCount, searchTermMatchSet, searchTermPredicate } from './listSqlHelpers'
import { parseSearchQuery, wordRankQuery, type SearchQuery, type SearchTerm } from './searchQuery'
import { noteReadModelPerf } from './readModelPerf'
import { searchWordsRankJoinSql, searchWordsRankSelect, searchWordsTable } from './searchWords'
import { sqlInList } from './sqlInList'
import { rememberListRowOrderKey, takeListOrderValues } from './listOrder'
import { deriveKindSchema, ownerRowidColumn, readModelListColumnNames, readModelSourceFieldForKind } from './schema'
import { sqlIdentifier, sqlScalarString as str, tableExists, withSchemaSnapshot } from './sqlConnection'
import { isSessionScope, vaultScopeOrderSql, vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ListFilterOptionsResult, ListQueryInput, ListQueryResult, ReadModelAggregateGroup, ReadModelAggregateOp, ReadModelAggregateResult, ReadModelGlobalSearchOptions, ReadModelGlobalSearchRow, ReadModelListFilterOptions, ReadModelListKind, ReadModelListRow, ReadModelQueryExplainResult, ReadModelQueryName } from './types'
import { workspaceSearchRow } from '../searchRows'
import { objectRelativePath } from '../../domain/objectStorage'
import { objectSchemas, type ObjectSchema } from '../../domain/objectSchemas'
import type { ObjectKind } from '../../domain/types'
import { errorMessage } from '../../domain/errors.ts'
import { clamp } from '../../domain/clamp.ts'
import { nowMs } from '../../domain/dateKeys'

type ListFilterOptionsHandler<K extends ReadModelListKind> = (db: ReadModelDb) => ListFilterOptionsResult<ReadModelListFilterOptions<K>>

/** Every list kind: one per read-model config. Each kind's list SQL and rows come from config (listSql.ts). */
export const readModelListQueryKinds = readModelKindConfigs.map((config) => config.kind)

const listFilterOptionsHandlers: Partial<{ [K in ReadModelListKind]: ListFilterOptionsHandler<K> }> = {
  task: queryTaskFilterOptionsFromDb,
}

export function queryListRows<K extends ReadModelListKind>(
  source: string | ReadModelDb,
  input: ListQueryInput<K>,
): ListQueryResult<ReadModelListRow<K>> {
  if (typeof source !== 'string') {
    const result = listPageExceedsStatementCap(input.page.limit) ? queryBoundedListPages(source, input) : queryListRowsFromDb(source, input)
    return appendExtraListRows(source, input, result)
  }
  return {
    rows: [],
    totalCount: 0,
    page: input.page,
    error: `Read-model list query is not implemented for ${input.kind}.`,
  }
}

/** The most rows one list statement reads (a bounded query, READ-1). */
const maxListPageRows = 200

function listPageExceedsStatementCap(limit: number) {
  return Number.isFinite(limit) && limit > maxListPageRows
}

/**
 * A session list (several vaults, one database: the device index): the same ordered query,
 * read in bounded pages of at most `maxListPageRows` until `page.limit` rows — what the
 * in-window merge's cursor walk gave a session list (a merged first page of 250, "load more"
 * to 500), never one statement past the bound. A one-vault list uses the same walk when the
 * caller asks for more than one statement. A later page that fails is set on the result;
 * rows already read stay.
 */
export function querySessionListRows<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListQueryResult<ReadModelListRow<K>> {
  return appendExtraListRows(db, input, queryBoundedListPages(db, input))
}

/** Rows a kind's extension adds after the indexed page (archived project ancestors). */
function appendExtraListRows<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>, result: ListQueryResult<ReadModelListRow<K>>): ListQueryResult<ReadModelListRow<K>> {
  if (result.error) return result
  const extraRaws = listSqlExtensionForKind(input.kind).extraRows?.(db, input, result.rows) ?? []
  if (extraRaws.length === 0) return result
  const extra = genericListRows(db, input.kind, extraRaws)
  if (extra.length === 0) return result
  return { ...result, rows: [...result.rows, ...extra] }
}

function queryBoundedListPages<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListQueryResult<ReadModelListRow<K>> {
  const limit = Number.isFinite(input.page.limit) ? Math.max(1, Math.floor(input.page.limit)) : 50
  const offset = Number.isFinite(input.page.offset) ? Math.max(0, Math.floor(input.page.offset)) : 0
  const first = queryListRowsFromDb(db, { ...input, page: { limit: Math.min(limit, maxListPageRows), offset } })
  const rows = [...first.rows]
  let error = first.error
  while (!error && rows.length < limit && rows.length < first.totalCount - offset) {
    const next = queryListRowsFromDb(db, { ...input, page: { limit: Math.min(limit - rows.length, maxListPageRows), offset: offset + rows.length } })
    if (next.error) {
      error = next.error
      break
    }
    if (next.rows.length === 0) break
    rows.push(...next.rows)
  }
  return error ? { ...first, rows, page: { limit, offset }, error } : { ...first, rows, page: { limit, offset } }
}

function queryListRowsFromDb<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListQueryResult<ReadModelListRow<K>> {
  const startedAt = performanceNow()
  const queryName = `${input.kind}.list` as ReadModelQueryName
  try {
    const page = normalizedPage(input.page)
    const query = listSqlForKind(db, input)
    const totalCount = scalarCount(db.conn, query.countSql, query.params)

    const raws = db.conn.all(query.rowsSql, [...query.params, page.limit, page.offset])
    const orderValues = raws.map((raw) => takeListOrderValues(raw, query.order))
    // One set-based hydration for the whole page (previews, extension fields): a bounded
    // number of statements per page, never one per row.
    const rows = genericListRows(db, input.kind, raws)
    rows.forEach((row, position) => rememberListRowOrderKey(row, { values: orderValues[position] ?? [], terms: query.order.terms }))
    const durationMs = performanceNow() - startedAt
    noteReadModelPerf('perf.list_query', durationMs, rows.length)

    return {
      rows,
      totalCount,
      page,
      diagnostics: {
        queryName,
        durationMs,
        rowCount: rows.length,
        explainPlan: input.explain ? explainReadModelListQueryFromDb(db, input).plan : undefined,
      },
    }
  } catch (error) {
    const durationMs = performanceNow() - startedAt
    noteReadModelPerf('perf.list_query', durationMs, 0)
    return emptyListResult(input, readModelQueryErrorMessage(readModelKindLabel(input.kind), error), durationMs)
  }
}

export function queryListFilterOptions<K extends ReadModelListKind>(
  source: string | ReadModelDb,
  input: { kind: K },
): ListFilterOptionsResult<ReadModelListFilterOptions<K>> {
  if (typeof source !== 'string') {
    const handler = listFilterOptionsHandlers[input.kind]
    if (handler) return handler(source)
  }
  return {
    options: {} as ReadModelListFilterOptions<K>,
    error: `Read-model filter options are not implemented for ${input.kind}.`,
  }
}

function queryTaskFilterOptionsFromDb(db: ReadModelDb): ListFilterOptionsResult<{ projectIds: string[]; assigneeIds: string[] }> {
  try {
    const assigneeJoin = joinSchema('task', 'assignees')
    const target = sqlIdentifier(assigneeJoin.targetColumn)
    const vaults = vaultScopeSql(db.scope)
    return {
      options: {
        projectIds: distinctTextValues(db, `SELECT DISTINCT "projectId" AS value FROM "task" WHERE ${vaults.sql} AND "projectId" IS NOT NULL AND trim("projectId") <> '' ORDER BY "projectId" COLLATE NOCASE ASC`, vaults.params),
        // People, then owning teams (task_assigneeTeams): both filter the list.
        assigneeIds: [
          ...distinctTextValues(db, `SELECT DISTINCT ${target} AS value FROM ${sqlIdentifier(assigneeJoin.tableName)} WHERE ${vaults.sql} AND ${target} IS NOT NULL AND trim(${target}) <> '' ORDER BY ${target} COLLATE NOCASE ASC`, vaults.params),
          ...distinctTextValues(db, `SELECT DISTINCT "teamId" AS value FROM "task_assigneeTeams" WHERE ${vaults.sql} AND trim("teamId") <> '' ORDER BY "teamId" COLLATE NOCASE ASC`, vaults.params),
        ],
      },
    }
  } catch (error) {
    return {
      options: { projectIds: [], assigneeIds: [] },
      error: readModelQueryErrorMessage('Task filter options', error),
    }
  }
}

// ─── Global search ───
// Every kind's owner table is searched in one UNION ALL query. Per kind, the
// title, alias, created-at, meta and matched columns come from its read-model
// config (title, alias, searchColumns / fts columns, globalSearch.meta) and the
// related-name matches from its project, task and person reference fields in
// `globalSearch.relatedFields` (default `listRow.relatedPreviewRows`).

export function queryGlobalSearchRowsFromDb(db: ReadModelDb, query: string, options: ReadModelGlobalSearchOptions = {}): ReadModelGlobalSearchRow[] {
  // The kinds' tables are resolved from one schema snapshot, not probed per kind and branch (PF13).
  const startedAt = performanceNow()
  const rows = withSchemaSnapshot(db.conn, () => globalSearchRows(db, query, options))
  // The query text stays here: the note gets the duration and the row count only.
  noteReadModelPerf('perf.search', performanceNow() - startedAt, rows.length)
  return rows
}

function globalSearchRows(db: ReadModelDb, query: string, options: ReadModelGlobalSearchOptions): ReadModelGlobalSearchRow[] {
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit ?? 100)) : 100
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset ?? 0)) : 0
  const requestedKinds = normalizeGlobalSearchKinds(options.kinds)
  if (!requestedKinds.length) return []
  const search = parseSearchQuery(query)
  // Text with no term to match (only emoji or punctuation) matches nothing, not everything (FR44).
  if (!search.blank && !search.terms.length) return []
  const order = globalSearchOrder(db, search, options)

  const params: Array<string | number> = [...order.params]
  const selects = requestedKinds
    .filter((kind) => tableExists(db.conn, ownerTableNameForGlobalKind(kind)))
    .map((kind) => globalSearchSelectSql(db, kind, search, options.archive ?? 'active', params, { ...order, branchLimit: limit + offset, excludeId: options.excludeId }))
    .filter(Boolean)
  if (!selects.length) return []

  // A session read over several vaults: one query, ties kept in the vaults' mount order, rows tagged with their vault.
  const vaultOrder = vaultScopeOrderSql(db.scope, 'global_rows')
  const sql = [
    order.with,
    'SELECT "kind", "id", "title", "createdAt", "updatedAt", "path", "meta", "vault_id"',
    `FROM (${selects.join(' UNION ALL ')}) global_rows`,
    `ORDER BY ${order.ranked ? '("rank" IS NULL), "rank" ASC, ' : ''}coalesce(${sqlIdentifier(order.sortField)}, '') ${order.direction}, "kind" ASC, lower(coalesce("title", '')) ASC, "id" ASC${vaultOrder ? `, ${vaultOrder} ASC` : ''}`,
    'LIMIT ? OFFSET ?',
  ].filter(Boolean).join(' ')
  const tag = isSessionScope(db.scope)
  return db.conn.all(sql, [...params, limit, offset]).map((row) => globalSearchRowFromSql(row, tag))
}

type GlobalSearchOrder = {
  /** A `WITH` clause of the ranked matches (empty when not ranked); its params come first. */
  with: string
  params: Array<string | number>
  ranked: boolean
  sortField: 'createdAt' | 'updatedAt'
  direction: 'ASC' | 'DESC'
}

/**
 * The order of a global search (SQ1 D2). A query with terms is ranked by relevance unless the
 * caller sorts by date: the word index's bm25 over every term (title weighted 10, body 1),
 * computed once for the query in a materialised CTE that each kind's branch joins. A row
 * matched only as a substring (the trigram leg) has no rank and comes after the ranked ones;
 * the date (updated, newest first) only breaks ties. A blank query (recent objects) and an
 * explicit Updated/Created sort keep the date order.
 */
function globalSearchOrder(db: ReadModelDb, search: SearchQuery, options: ReadModelGlobalSearchOptions): GlobalSearchOrder {
  const sort = options.sort ?? 'relevance'
  const sortField = sort === 'created' ? 'createdAt' : 'updatedAt'
  const direction = sort === 'relevance' ? 'DESC' : options.direction === 'asc' ? 'ASC' : 'DESC'
  const rankQuery = sort === 'relevance' && tableExists(db.conn, searchWordsTable) ? wordRankQuery(search) : null
  if (!rankQuery) return { with: '', params: [], ranked: false, sortField, direction }
  return { with: `WITH ${globalSearchRankedCte} AS MATERIALIZED (${searchWordsRankSelect()})`, params: [rankQuery], ranked: true, sortField, direction }
}

const globalSearchRankedCte = 'global_ranked'

/**
 * Hydrates global-search-shaped rows for specific object ids of one kind.
 * Used by semantic search to turn cosine top-K (kind, id) candidates into
 * the same row shape FTS global search returns. Result order is unspecified;
 * callers re-order by their own ranking.
 */
export function queryGlobalSearchRowsByIdsFromDb(db: ReadModelDb, kind: ReadModelListKind, ids: readonly string[]): ReadModelGlobalSearchRow[] {
  const uniqueIds = ids.filter((id, index, all) => id && all.indexOf(id) === index)
  if (!uniqueIds.length) return []
  if (!normalizeGlobalSearchKinds([kind]).length) return []
  if (!tableExists(db.conn, ownerTableNameForGlobalKind(kind))) return []
  const alias = globalSearchAlias(kind)
  const vaults = vaultScopeSql(db.scope, alias)
  const tag = isSessionScope(db.scope)
  return sqlInList(db.conn, `${globalSearchRowSelectSql(kind, alias)} WHERE ${vaults.sql} AND ${alias}."id"`, uniqueIds, { params: vaults.params }).map((row) => globalSearchRowFromSql(row, tag))
}

function globalSearchRowFromSql(row: Record<string, unknown>, tagVault = false): ReadModelGlobalSearchRow {
  const kind = str(row.kind) as ReadModelListKind
  const id = str(row.id)
  const searchRow = workspaceSearchRow(
    kind,
    id,
    str(row.title),
    optStr(row.createdAt),
    str(row.updatedAt),
    str(row.path),
    globalSearchMeta(kind, id, str(row.meta)),
  )
  return tagVault ? { ...searchRow, vaultId: str(row.vault_id) } : searchRow
}

function normalizeGlobalSearchKinds(kinds: readonly ReadModelListKind[] | undefined): ReadModelListKind[] {
  const supportedKinds = new Set(readModelListQueryKinds)
  const requested = kinds?.length ? kinds : readModelListQueryKinds
  return requested.filter((kind, index, all) => supportedKinds.has(kind) && all.indexOf(kind) === index)
}

function ownerTableNameForGlobalKind(kind: ReadModelListKind) {
  return deriveKindSchema(kind).tableName
}

/** `SELECT kind, id, title, createdAt, updatedAt, path, meta, vault_id[, rank] FROM <table> <alias>[ <rank join>]` for one kind. */
function globalSearchRowSelectSql(kind: ReadModelListKind, alias: string, ranked?: { rank: string; join: string }) {
  return [
    'SELECT',
    `'${kind}' AS "kind",`,
    `${alias}."id" AS "id",`,
    `${globalSearchTitleExpression(kind, alias)} AS "title",`,
    `${globalSearchCreatedAtExpression(kind, alias)} AS "createdAt",`,
    `${alias}."updatedAt" AS "updatedAt",`,
    `${alias}."path" AS "path",`,
    `${globalSearchMetaExpression(kind, alias)} AS "meta",`,
    `${alias}."vault_id" AS "vault_id"${ranked ? `, ${ranked.rank} AS "rank"` : ''}`,
    `FROM ${sqlIdentifier(ownerTableNameForGlobalKind(kind))} ${alias}${ranked?.join ?? ''}`,
  ].join(' ')
}

function globalSearchSelectSql(
  db: ReadModelDb,
  kind: ReadModelListKind,
  search: SearchQuery,
  archive: ReadModelGlobalSearchOptions['archive'],
  params: Array<string | number>,
  page: GlobalSearchOrder & { branchLimit: number; excludeId?: string },
) {
  const alias = globalSearchAlias(kind)
  // The ranked rows join through their word-index key: the CTE holds every match once, by key rowid.
  const rankJoin = page.ranked ? searchWordsRankJoinSql(globalSearchRankedCte, alias) : ''
  if (page.ranked) params.push(kind)
  const vaults = vaultScopeSql(db.scope, alias)
  params.push(...vaults.params)
  const clauses = [vaults.sql, ...globalSearchBaseClauses(alias, archive, params, page.excludeId)]
  for (const term of search.terms) {
    const termClauses = globalSearchTermClauses(db, kind, alias, term, params)
    clauses.push(termClauses.length ? `(${termClauses.join(' OR ')})` : '0')
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
  // The page needs at most limit + offset rows of any one kind, so each branch is cut to that
  // many in the final order (its kind is constant; the sort keys are the outer ORDER BY's).
  // Written over the owner row's expressions: a result alias would lose to a same-named column.
  const sortExpression = page.sortField === 'createdAt' ? globalSearchCreatedAtExpression(kind, alias) : `${alias}."updatedAt"`
  const vaultOrder = vaultScopeOrderSql(db.scope, alias)
  const order = `ORDER BY ${page.ranked ? '(gr."rank" IS NULL), gr."rank" ASC, ' : ''}coalesce(${sortExpression}, '') ${page.direction}, lower(coalesce(${globalSearchTitleExpression(kind, alias)}, '')) ASC, ${alias}."id" ASC${vaultOrder ? `, ${vaultOrder} ASC` : ''}`
  params.push(page.branchLimit)
  return `SELECT * FROM (${globalSearchRowSelectSql(kind, alias, page.ranked ? { rank: 'gr."rank"', join: rankJoin } : undefined)}${where} ${order} LIMIT ?)`
}

function globalSearchBaseClauses(alias: string, archive: ReadModelGlobalSearchOptions['archive'], params: Array<string | number>, excludeId?: string) {
  const clauses: string[] = []
  const archiveClause = archiveFilterClause(alias, archive ?? 'active')
  if (archiveClause) {
    params.push(...archiveClause.params)
    clauses.push(archiveClause.where)
  }
  if (excludeId) {
    params.push(excludeId)
    clauses.push(`${alias}."id" <> ?`)
  }
  return clauses
}

/**
 * One term's match on a kind's rows, set-based: every clause is an uncorrelated
 * `IN (SELECT …)` over FTS5 index lookups that SQLite evaluates once per query (the row's own
 * text and the referenced objects' text), never a subquery per owner row.
 */
function globalSearchTermClauses(db: ReadModelDb, kind: ReadModelListKind, alias: string, term: SearchTerm, params: Array<string | number>) {
  const own = searchTermPredicate(db, kind, term, `${alias}."vault_id"`, `${alias}."id"`, { words: ['title', 'body'] }, `${alias}.${sqlIdentifier(ownerRowidColumn)}`)
  params.push(...own.params)
  return [own.sql, ...globalSearchRelatedClauses(db, kind, alias, term, params)]
}

/**
 * Related-name matches: a referenced object's title, and the fields its kind is
 * `matchedWhenReferenced` by (project: description), for a scalar or join reference (KIND-2).
 * The matching referenced objects are one set per field, and a row matches when its
 * reference is in it, in its own vault.
 */
function globalSearchRelatedClauses(db: ReadModelDb, kind: ReadModelListKind, alias: string, term: SearchTerm, params: Array<string | number>) {
  const config = readModelConfigForKind(kind)
  const schema = deriveKindSchema(kind)
  const clauses: string[] = []
  for (const field of config?.globalSearch?.relatedFields ?? config?.listRow?.relatedPreviewRows ?? []) {
    const join = schema.joins.find((item) => item.sourceField === field)
    const targetKind = join?.targetKind ?? readModelSourceFieldForKind(kind, field)?.references
    if (!targetKind) continue
    if (join && !tableExists(db.conn, join.tableName)) continue
    const alsoMatched = readModelConfigForKind(targetKind)?.globalSearch?.matchedWhenReferenced ?? []
    const matched = searchTermMatchSet(db, targetKind, term, {
      trigram: [...readModelTitleSourceColumns(targetKind), ...alsoMatched],
      words: alsoMatched.length ? ['title', 'body'] : ['title'],
    })
    if (!matched) continue
    params.push(...matched.params)
    clauses.push(join
      ? `(${alias}."vault_id", ${alias}."id") IN (SELECT gj."vault_id", gj.${sqlIdentifier(join.ownerColumn)} FROM ${sqlIdentifier(join.tableName)} gj WHERE (gj."vault_id", gj.${sqlIdentifier(join.targetColumn)}) IN (${matched.sql}))`
      : `(${alias}."vault_id", ${alias}.${sqlIdentifier(field)}) IN (${matched.sql})`)
  }
  return clauses
}

/** The SQL alias of `kind`'s owner table in read-model search SQL (config `alias`, default the kind). */
export function globalSearchAlias(kind: ReadModelListKind) {
  return listSqlAlias(kind)
}

/** SQL: the display title of the `kind` row aliased `alias` (config `title`). */
export function globalSearchTitleExpression(kind: ReadModelListKind, alias: string) {
  return readModelTitleSql(kind, alias)
}

/** The created time, or the update time for a kind without one (chats). */
function globalSearchCreatedAtExpression(kind: ReadModelListKind, alias: string) {
  const hasCreatedAt = deriveKindSchema(kind).columns.some((column) => column.name === 'createdAt')
  return `${alias}.${hasCreatedAt ? '"createdAt"' : '"updatedAt"'}`
}

/** SQL: the kind's `globalSearch.meta` field ('' when unset); `globalSearchMeta` completes the meta line. */
function globalSearchMetaExpression(kind: ReadModelListKind, alias: string) {
  const meta = readModelConfigForKind(kind)?.globalSearch?.meta
  return meta ? `coalesce(${alias}.${sqlIdentifier(meta.field)}, '')` : `''`
}

/**
 * A row's meta line: the kind's `globalSearch.meta` field or, for a kind without one or an
 * `orPath` field left empty, the object's canonical vault-relative path. The path comes from
 * `objectRelativePath`, the one owner that validates the id first (Y14), never from SQL that
 * concatenates an unchecked id ('' for chats and for an invalid id).
 */
function globalSearchMeta(kind: ReadModelListKind, id: string, field: string) {
  const meta = readModelConfigForKind(kind)?.globalSearch?.meta
  if (meta && !meta.orPath) return field
  return field || objectRelativePath(kind, id)
}

// ─── Explain ───

export function explainTaskListQueryFromDb(db: ReadModelDb, input: ListQueryInput<'task'>) {
  return explainReadModelListQueryFromDb(db, input)
}

export function explainReadModelListQueryFromDb<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>) {
  const query = listSqlForKind(db, input)
  const page = normalizedPage(input.page)
  const params = [...query.params, page.limit, page.offset]
  const plan = db.conn.all(`EXPLAIN QUERY PLAN ${query.rowsSql}`, params)
    .map((row) => str(row.detail) || Object.values(row).map(str).filter(Boolean).join(' '))
  return {
    queryName: `${input.kind}.list` as ReadModelQueryName,
    sql: query.rowsSql,
    params,
    plan,
  }
}

export function explainReadModelQuery(
  source: string | ReadModelDb,
  queryName: ReadModelQueryName,
  input: unknown,
): ReadModelQueryExplainResult {
  if (typeof source !== 'string' && isListQueryName(queryName)) {
    return explainReadModelListQueryFromDb(source, listExplainInput(queryKindFromName(queryName), input))
  }
  if (typeof source === 'string') {
    return {
      queryName,
      sql: '',
      params: [],
      plan: [readModelStatus(source).lastError ?? `Read-model explain is not wired to an open SQLite database for ${queryName}.`],
    }
  }
  return {
    queryName,
    sql: '',
    params: [],
    plan: [`Read-model explain is not implemented for ${queryName}.`],
  }
}

/** Every kind's list SQL comes from the config-driven builder; there are no per-kind builders. */
function listSqlForKind(db: ReadModelDb, input: ListQueryInput<ReadModelListKind>): ListSqlQuery {
  return genericListSql(db, input)
}

function isListQueryName(queryName: ReadModelQueryName): queryName is `${ReadModelListKind}.list` {
  return queryName.endsWith('.list')
}

function queryKindFromName(queryName: `${ReadModelListKind}.list`): ReadModelListKind {
  return queryName.slice(0, -'.list'.length) as ReadModelListKind
}

function listExplainInput<K extends ReadModelListKind>(kind: K, input: unknown): ListQueryInput<K> {
  const value = input && typeof input === 'object' ? input as Partial<ListQueryInput<K>> : {}
  const page = value.page && typeof value.page === 'object' ? value.page : undefined
  return {
    kind,
    search: typeof value.search === 'string' ? value.search : '',
    filters: value.filters && typeof value.filters === 'object' ? value.filters : {},
    sort: Array.isArray(value.sort) ? value.sort : undefined,
    page: {
      limit: typeof page?.limit === 'number' ? page.limit : 25,
      offset: typeof page?.offset === 'number' ? page.offset : 0,
    },
    includeRelatedNameMatches: value.includeRelatedNameMatches,
    explain: true,
  }
}

export function emptyReadModelListResult<K extends ReadModelListKind>(
  vaultPath: string,
  input: ListQueryInput<K>,
): ListQueryResult<ReadModelListRow<K>> {
  return {
    rows: [],
    totalCount: 0,
    page: input.page,
    diagnostics: {
      queryName: `${input.kind}.list` as ReadModelQueryName,
      durationMs: 0,
      rowCount: 0,
    },
    error: readModelStatus(vaultPath).lastError,
  }
}

function emptyListResult<K extends ReadModelListKind>(input: ListQueryInput<K>, error: string, durationMs: number): ListQueryResult<ReadModelListRow<K>> {
  return {
    rows: [],
    totalCount: 0,
    page: normalizedPage(input.page),
    diagnostics: {
      queryName: `${input.kind}.list` as ReadModelQueryName,
      durationMs,
      rowCount: 0,
    },
    error,
  }
}

function readModelKindLabel(kind: ReadModelListKind) {
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

function readModelQueryErrorMessage(kind: string, error: unknown) {
  const message = errorMessage(error)
  return `${kind} read-model query failed: ${message}`
}

function distinctTextValues(db: ReadModelDb, sql: string, params: readonly string[]) {
  return db.conn.all(sql, params).map((row) => str(row.value)).filter(Boolean)
}

function normalizedPage(page: ListQueryInput<'task'>['page']) {
  return {
    limit: clamp(Math.floor(page.limit), 1, maxListPageRows),
    offset: Math.max(0, Math.floor(page.offset)),
  }
}

function performanceNow() {
  return typeof performance !== 'undefined' ? performance.now() : nowMs()
}

// --- Aggregate rollups (COUNT/SUM/GROUP BY in SQL, never a broad row fetch) ---
// poutine-view blocks (docs/object-table-block-design.md) need rollups/chart
// series over the FULL filtered result, not just the displayed page. This
// reuses the list query's WHERE/JOIN (genericListWhere: same filters/search as
// the paged list query) and runs real SQL aggregate functions — the read model
// never materializes more than `groupLimit` rows for a group-by, regardless of
// how many objects match.

/** A safe, quoted SQL expression for `field`/`kind`, or null — field/sum names come from unvalidated poutine-view YAML. */
function aggregateFieldExpr(kind: ReadModelListKind, alias: string, field: string): string | null {
  // A computed column (e.g. task openSubtaskCount) is a real per-row SQL expression, not a column.
  const computed = listComputedColumnSql(kind, field, alias)
  if (computed) return computed
  return readModelListColumnNames(kind).includes(field) ? `${alias}.${sqlIdentifier(field)}` : null
}

// A number-typed field is stored with INTEGER/REAL affinity (schema.ts); the
// typeof guard just excludes a mistyped (TEXT) sum target from coercing.
function sqlSumExpr(expr: string): string {
  return `SUM(CASE WHEN typeof(${expr}) IN ('integer','real') THEN ${expr} ELSE 0 END)`
}

function groupByResult(op: Extract<ReadModelAggregateOp, { op: 'group-by' }>, groups: ReadModelAggregateGroup[], otherCount = 0, otherValue = 0): ReadModelAggregateResult {
  return { ...op, groups, otherCount, otherValue }
}

/**
 * Computes one rollup (count/sum/group-by) entirely in SQL over every row
 * matching `input`'s filters/search — never fetches the matching rows
 * themselves. `groupLimit` bounds a group-by's head groups (default 20,
 * poutine-view's chart cap); anything past it collapses into one "Other"
 * bucket, sized from a second small aggregate query, not from unfetched rows.
 * A failed query throws: a broken index must not look like an empty vault.
 */
export function queryAggregateRollup<K extends ReadModelListKind>(
  db: ReadModelDb,
  input: ListQueryInput<K>,
  op: ReadModelAggregateOp,
  groupLimit = 20,
): ReadModelAggregateResult {
  const alias = listSqlAlias(input.kind)
  const where = genericListWhere(db, input)
  const fromSql = `FROM ${sqlIdentifier(deriveKindSchema(input.kind).tableName)} ${alias}${where.joinSql}${where.sql}`

  if (op.op === 'count') return { ...op, value: scalarCount(db.conn, `SELECT COUNT(*) AS count ${fromSql}`, where.params) }

  if (op.op === 'sum') {
    const expr = aggregateFieldExpr(input.kind, alias, op.field)
    if (!expr) return { ...op, value: 0, skipped: 0 }
    const value = num(db.conn.get(`SELECT ${sqlSumExpr(expr)} AS value ${fromSql}`, where.params)?.value)
    return { ...op, value, skipped: 0 }
  }

  const keyExpr = aggregateFieldExpr(input.kind, alias, op.field)
  if (!keyExpr) return groupByResult(op, [])
  const sumExpr = op.sum ? aggregateFieldExpr(input.kind, alias, op.sum) : null
  const valueSql = sumExpr ? sqlSumExpr(sumExpr) : 'COUNT(*)'

  const allGroups: ReadModelAggregateGroup[] = db.conn.all(`SELECT ${keyExpr} AS "key", COUNT(*) AS count, ${valueSql} AS value ${fromSql} GROUP BY ${keyExpr} ORDER BY value DESC, "key" ASC LIMIT ?`, [...where.params, groupLimit + 1])
    .map((row) => ({ key: str(row.key), count: num(row.count), value: num(row.value) }))
  if (allGroups.length <= groupLimit) return groupByResult(op, allGroups)

  // More groups exist than the cap: keep the top (groupLimit - 1) and fold
  // the rest into "Other", sized from a second query (grand total minus
  // the head) — never from rows already fetched.
  const head = allGroups.slice(0, groupLimit - 1)
  const totalRow = db.conn.get(`SELECT COUNT(*) AS count, ${valueSql} AS value ${fromSql}`, where.params) ?? {}
  const headCount = head.reduce((sum, group) => sum + group.count, 0)
  const headValue = head.reduce((sum, group) => sum + group.value, 0)
  return groupByResult(op, head, Math.max(0, num(totalRow.count) - headCount), Math.max(0, num(totalRow.value) - headValue))
}

// ─── Calendar rows ───
// The calendar's rows of one date range (the month grid on screen, or one day for the day
// panel and the AI day tool): per calendar kind, the objects whose calendar date field
// (descriptor `[calendar] dateField`, KIND-2) falls in the range, with the kind's list
// filters and search. One bounded statement per kind (READ-1): the range is in SQL, never a
// whole-vault read cut down in the window.

/** The most rows one kind gives a range (a six-week grid's id and date pairs; `truncatedKinds` says when more matched). */
export const calendarRowsKindLimit = 1000

export type CalendarRowsArgs = {
  /** The range's first and last local day (`YYYY-MM-DD`, inclusive), for date fields. */
  from: string
  to: string
  /** The UTC instants of the local start of `from` and of the day after `to`, for timestamp fields (STORE-5, STORE-10). */
  fromInstant: string
  toInstant: string
  search?: string
  /** The kinds to read, each with its list filters (archive, status, …). */
  kinds: ReadonlyArray<{ kind: ReadModelListKind; filters?: Record<string, unknown> }>
}

export type CalendarRowsResult = {
  /** `value`: the date field as stored (a day key, or a UTC instant the window turns into its local day). */
  rows: Array<{ kind: ReadModelListKind; id: string; value: string }>
  truncatedKinds: ReadModelListKind[]
}

/** The calendar date field of `kind`, when it has one stored as a list column. */
function calendarDateColumn(kind: ReadModelListKind): { field: string; instant: boolean } | null {
  const field = (objectSchemas[kind as ObjectKind] as ObjectSchema | undefined)?.calendar?.dateField
  if (!field || !readModelListColumnNames(kind).includes(field)) return null
  return { field, instant: readModelSourceFieldForKind(kind, field)?.type === 'datetime' }
}

export function queryCalendarRows(db: ReadModelDb, args: CalendarRowsArgs): CalendarRowsResult {
  const result: CalendarRowsResult = { rows: [], truncatedKinds: [] }
  for (const { kind, filters } of args.kinds) {
    const date = calendarDateColumn(kind)
    if (!date) continue
    const alias = listSqlAlias(kind)
    const input = { kind, search: args.search ?? '', filters: filters ?? {}, page: { limit: 1, offset: 0 } } as unknown as ListQueryInput<ReadModelListKind>
    const where = genericListWhere(db, input)
    const column = `${alias}.${sqlIdentifier(date.field)}`
    const range = date.instant
      ? { sql: `${column} >= ? AND ${column} < ?`, params: [args.fromInstant, args.toInstant] }
      : { sql: `${column} >= ? AND ${column} <= ?`, params: [args.from, args.to] }
    const table = sqlIdentifier(deriveKindSchema(kind).tableName)
    const rows = db.conn.all(
      `SELECT ${alias}."id" AS "id", ${column} AS "value" FROM ${table} ${alias}${where.joinSql}${where.sql} AND ${range.sql} ORDER BY ${column}, ${alias}."id" LIMIT ?`,
      [...where.params, ...range.params, calendarRowsKindLimit + 1],
    )
    if (rows.length > calendarRowsKindLimit) result.truncatedKinds.push(kind)
    for (const row of rows.slice(0, calendarRowsKindLimit)) result.rows.push({ kind, id: String(row.id), value: String(row.value ?? '') })
  }
  return result
}
