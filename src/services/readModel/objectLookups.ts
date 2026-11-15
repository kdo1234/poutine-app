import { globalSearchAlias, globalSearchTitleExpression, readModelListQueryKinds } from './queries'
import { deriveKindSchema, ownerRowidColumn, titleFoldColumn } from './schema'
import { sqlIdentifier, type SqlParam } from './sqlConnection'
import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import { foldNameForComparison } from '../../domain/nameFolding'
import { normalizeReferenceText } from '../../domain/references'
import type { ReadModelListKind } from './types'
import { sqlInList } from './sqlInList'
import { readModelTitleSourceColumns } from './listSqlHelpers'
import { objectPickerSizes } from '../../domain/objectPickerSizes'
import { uniqueSorted } from '../../domain/uniqueSorted'
import { clamp } from '../../domain/clamp'

// Bounded single-purpose lookups over the read-model owner tables, for the
// checks that used to scan loaded records: "is this title taken", "does this
// id exist", "what is the highest sequence in this context". Every column
// name is checked against the kind's derived read-model schema, so callers
// name columns from schema metadata and nothing here knows a specific kind.

export type ObjectTitleLookupOptions = {
  /** `active` (default) ignores archived objects. */
  archive?: 'active' | 'withArchived'
  /** Ids that never count as a match (the object being renamed). */
  excludeIds?: readonly string[]
  limit?: number
}

/** The most title candidates any one lookup returns (READ-1: a candidate page is bounded). */
export const titleCandidateLimit = 200
const defaultRecentTitleCandidates = 100

/** Ids of `kind` objects whose display title equals `title` under
 *  `foldNameForComparison` (trimmed, NFKC, Unicode case folding), sorted by id.
 *  The title is the kind's read-model title (the one global search shows),
 *  folded in TypeScript when the row is written (`title_fold`, indexed with the
 *  vault), so the lookup is an indexed equality — no SQL function. */
export function queryObjectIdsWithTitle({ conn, scope }: ReadModelDb, kind: ReadModelListKind, title: string, options: ObjectTitleLookupOptions = {}): string[] {
  const wanted = foldNameForComparison(title)
  if (!wanted || !isLookupKind(kind)) return []
  const alias = globalSearchAlias(kind)
  const vaults = vaultScopeSql(scope, alias)
  const clauses = [vaults.sql, `${alias}.${sqlIdentifier(titleFoldColumn)} = ?`]
  const params: SqlParam[] = [...vaults.params, wanted]
  if ((options.archive ?? 'active') === 'active') clauses.push(`coalesce(${alias}."archived", 0) = 0`)
  const excluded = new Set((options.excludeIds ?? []).filter(Boolean))
  const limit = Math.max(1, Math.floor(options.limit ?? objectPickerSizes.titleLookup))
  const table = deriveKindSchema(kind).tableName
  return withoutExcludedIds(conn.all(`SELECT ${alias}."id" AS "id" FROM ${sqlIdentifier(table)} ${alias} WHERE ${clauses.join(' AND ')} ORDER BY ${alias}."id" LIMIT ?`, [...params, limit + excluded.size]), excluded, limit)
}

export type ObjectTitleCandidate = { id: string; title: string }

/** Up to `limit` (at most `titleCandidateLimit`) active `kind` objects with their display
 *  titles, most recently updated first: a page of recents for a picker (the Share sheet's
 *  project choices). Name matching goes through `queryObjectTitleMatches`, not this page. */
export function queryObjectTitleCandidates({ conn, scope }: ReadModelDb, kind: ReadModelListKind, options: { limit?: number } = {}): ObjectTitleCandidate[] {
  if (!isLookupKind(kind)) return []
  const alias = globalSearchAlias(kind)
  const limit = clamp(Math.floor(options.limit ?? defaultRecentTitleCandidates), 1, titleCandidateLimit)
  const table = deriveKindSchema(kind).tableName
  const vaults = vaultScopeSql(scope, alias)
  return conn.all(`SELECT ${alias}."id" AS "id", ${globalSearchTitleExpression(kind, alias)} AS "title" FROM ${sqlIdentifier(table)} ${alias} WHERE ${vaults.sql} AND coalesce(${alias}."archived", 0) = 0 ORDER BY coalesce(${alias}."updatedAt", '') DESC, ${alias}."id" LIMIT ?`, [...vaults.params, limit])
    .map((row) => ({ id: String(row.id), title: String(row.title ?? '') }))
}

/** Distinct three-character windows of `text`, with how often each repeats. */
function trigramCounts(text: string) {
  const counts = new Map<string, number>()
  const characters = Array.from(text)
  for (let start = 0; start + 3 <= characters.length; start += 1) {
    const gram = characters.slice(start, start + 3).join('')
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return counts
}

/**
 * The `kind` objects whose display title may fuzzy-match `query` (dictation: a spoken name
 * against the kind's titles), whatever their age. The kind's own trigram FTS table answers
 * it, restricted to the columns the title is built from: an object is a candidate when its
 * title shares enough three-character windows with the query to be within the edit
 * distance the caller's ranking accepts (it keeps a title only at similarity 0.68, so at
 * most 32% of the characters differ; each edit destroys at most 3 windows), the best
 * sharers first, at most `titleCandidateLimit`. A query under three characters can only
 * equal a title, answered by the folded-title column. A kind whose title is not in its FTS
 * table (chats) answers its recents page instead.
 */
export function queryObjectTitleMatches(db: ReadModelDb, kind: ReadModelListKind, query: string, options: { limit?: number } = {}): ObjectTitleCandidate[] {
  const { conn, scope } = db
  const normalized = normalizeReferenceText(query)
  if (!normalized || !isLookupKind(kind)) return []
  const limit = clamp(Math.floor(options.limit ?? titleCandidateLimit), 1, titleCandidateLimit)
  const alias = globalSearchAlias(kind)
  const schema = deriveKindSchema(kind)
  const table = sqlIdentifier(schema.tableName)
  const titleSql = globalSearchTitleExpression(kind, alias)
  const vaults = vaultScopeSql(scope, alias)
  const active = `coalesce(${alias}."archived", 0) = 0`
  const counts = trigramCounts(normalized)
  if (counts.size === 0) {
    return conn.all(`SELECT ${alias}."id" AS "id", ${titleSql} AS "title" FROM ${table} ${alias} WHERE ${vaults.sql} AND ${alias}.${sqlIdentifier(titleFoldColumn)} = ? AND ${active} ORDER BY ${alias}."id" LIMIT ?`, [...vaults.params, foldNameForComparison(query), limit])
      .map((row) => ({ id: String(row.id), title: String(row.title ?? '') }))
  }
  // The FTS columns the title text comes from (a note's stored title: its body, a superset prefilter).
  const titleColumns = new Set(readModelTitleSourceColumns(kind))
  const fts = schema.fts
  const searched = fts ? fts.columns.filter((column) => titleColumns.has(column)) : []
  if (!fts || searched.length === 0) return queryObjectTitleCandidates(db, kind, { limit })
  const total = Array.from(normalized).length - 2
  const threshold = Math.max(1, Math.ceil((total - 3 * Math.floor(Array.from(normalized).length * 0.32)) / Math.max(...counts.values())))
  const ftsTable = sqlIdentifier(fts.tableName)
  const ftsVaults = vaultScopeSql(scope)
  const matches = [...counts.keys()].map(() => `SELECT rowid AS "rid" FROM ${ftsTable} WHERE ${ftsTable} MATCH ? AND ${ftsVaults.sql}`).join(' UNION ALL ')
  const filter = `{${searched.join(' ')}} : `
  return conn.all(
    `SELECT ${alias}."id" AS "id", ${titleSql} AS "title" FROM (SELECT g."rid", COUNT(*) AS "hits" FROM (${matches}) g GROUP BY g."rid" HAVING COUNT(*) >= ?) c CROSS JOIN ${table} ${alias} ON ${alias}.${sqlIdentifier(ownerRowidColumn)} = c."rid" WHERE ${vaults.sql} AND ${active} ORDER BY c."hits" DESC, ${alias}."id" LIMIT ?`,
    [...[...counts.keys()].flatMap((gram) => [`${filter}"${gram.replaceAll('"', '""')}"`, ...ftsVaults.params]), threshold, ...vaults.params, limit],
  ).map((row) => ({ id: String(row.id), title: String(row.title ?? '') }))
}

/** The subset of `ids` that exist as `kind` objects (archived included), sorted. */
export function queryExistingObjectIds({ conn, scope }: ReadModelDb, kind: ReadModelListKind, ids: readonly string[]): string[] {
  const unique = uniqueSorted(ids.filter(Boolean))
  if (!unique.length || !isLookupKind(kind)) return []
  const table = deriveKindSchema(kind).tableName
  const vaults = vaultScopeSql(scope)
  // Sorted ids in sorted chunks: one id is in one chunk, so DISTINCT and the order hold.
  return sqlInList(conn, `SELECT DISTINCT "id" FROM ${sqlIdentifier(table)} WHERE ${vaults.sql} AND "id"`, unique, { params: vaults.params, suffix: ' ORDER BY "id"' })
    .map((row) => String(row.id))
}

/** `columns` of the given `kind` rows (archived included), as text keyed by id;
 *  ids that are not indexed are absent. Throws for a column that is not in the
 *  kind's read-model schema. */
export function queryObjectColumnValues({ conn, scope }: ReadModelDb, kind: ReadModelListKind, ids: readonly string[], columns: readonly string[]): Record<string, Record<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length || !columns.length || !isLookupKind(kind)) return {}
  const schema = deriveKindSchema(kind)
  const known = new Set(schema.columns.map((entry) => entry.name))
  for (const name of columns) {
    if (!known.has(name)) throw new Error(`${kind} read model has no column ${name}.`)
  }
  const selected = [...new Set(columns)]
  const vaults = vaultScopeSql(scope)
  const rows = sqlInList(conn, `SELECT "id", ${selected.map(sqlIdentifier).join(', ')} FROM ${sqlIdentifier(schema.tableName)} WHERE ${vaults.sql} AND "id"`, unique, { params: vaults.params })
  return Object.fromEntries(rows.map((row) => [String(row.id), Object.fromEntries(selected.map((name) => [name, row[name] === null || row[name] === undefined ? '' : String(row[name])]))]))
}

/** Up to `limit` ids of `kind` objects (archived included) whose text `column`
 *  contains `text` verbatim, ignoring `excludeIds`, sorted by id: "does anything
 *  else still reference this asset" before an asset file is deleted. Throws for a
 *  column that is not in the kind's read-model schema. */
export function queryObjectIdsWithColumnContaining(
  { conn, scope }: ReadModelDb,
  kind: ReadModelListKind,
  column: string,
  text: string,
  options: { excludeIds?: readonly string[]; limit?: number } = {},
): string[] {
  if (!text || !isLookupKind(kind)) return []
  const schema = deriveKindSchema(kind)
  if (!schema.columns.some((entry) => entry.name === column)) throw new Error(`${kind} read model has no column ${column}.`)
  const vaults = vaultScopeSql(scope)
  const clauses = [vaults.sql, `instr(coalesce(${sqlIdentifier(column)}, ''), ?) > 0`]
  const params: SqlParam[] = [...vaults.params, text]
  const excluded = new Set((options.excludeIds ?? []).filter(Boolean))
  const limit = Math.max(1, Math.floor(options.limit ?? objectPickerSizes.titleLookup))
  return withoutExcludedIds(conn.all(`SELECT "id" FROM ${sqlIdentifier(schema.tableName)} WHERE ${clauses.join(' AND ')} ORDER BY "id" LIMIT ?`, [...params, limit + excluded.size]), excluded, limit)
}

/** Up to `limit` ids of `kind` objects (archived included) whose `column` equals one of
 *  `values`, sorted by id: an unnamed dated object found by its date. Throws for a column
 *  that is not in the kind's read-model schema. */
export function queryObjectIdsWithColumnValue(
  { conn, scope }: ReadModelDb,
  kind: ReadModelListKind,
  column: string,
  values: readonly string[],
  options: { limit?: number } = {},
): string[] {
  const unique = [...new Set(values.filter(Boolean))]
  if (!unique.length || !isLookupKind(kind)) return []
  const schema = deriveKindSchema(kind)
  if (!schema.columns.some((entry) => entry.name === column)) throw new Error(`${kind} read model has no column ${column}.`)
  const limit = Math.max(1, Math.floor(options.limit ?? objectPickerSizes.titleLookup))
  const vaults = vaultScopeSql(scope)
  // Each chunk answers its first `limit` ids; the first `limit` of their merge are the answer.
  const ids = sqlInList(conn, `SELECT "id" FROM ${sqlIdentifier(schema.tableName)} WHERE ${vaults.sql} AND ${sqlIdentifier(column)}`, unique, { params: vaults.params, suffix: ' ORDER BY "id" LIMIT ?', suffixParams: [limit] })
    .map((row) => String(row.id))
  return uniqueSorted(ids).slice(0, limit)
}

/** MAX(`column`) over the `kind` rows whose `where` columns equal the given
 *  values (archived included), ignoring `excludeIds`; null when no row matches.
 *  Throws for a column that is not in the kind's read-model schema. */
export function queryMaxColumnValue(
  { conn, scope }: ReadModelDb,
  kind: ReadModelListKind,
  column: string,
  where: Readonly<Record<string, string>>,
  options: { excludeIds?: readonly string[] } = {},
): number | null {
  const schema = deriveKindSchema(kind)
  const columns = new Set(schema.columns.map((entry) => entry.name))
  for (const name of [column, ...Object.keys(where)]) {
    if (!columns.has(name)) throw new Error(`${kind} read model has no column ${name}.`)
  }
  const vaults = vaultScopeSql(scope)
  const clauses: string[] = [vaults.sql]
  const params: SqlParam[] = [...vaults.params]
  for (const [name, value] of Object.entries(where)) {
    clauses.push(`coalesce(${sqlIdentifier(name)}, '') = ?`)
    params.push(value)
  }
  // The excluded ids are skipped in the rows read, not bound (PF3): the highest values first,
  // one more row than there are excluded ids, and the first row left is the maximum.
  const excluded = new Set((options.excludeIds ?? []).filter(Boolean))
  clauses.push(`${sqlIdentifier(column)} IS NOT NULL`)
  const rows = conn.all(`SELECT "id", ${sqlIdentifier(column)} AS "value" FROM ${sqlIdentifier(schema.tableName)} WHERE ${clauses.join(' AND ')} ORDER BY ${sqlIdentifier(column)} DESC LIMIT ?`, [...params, excluded.size + 1])
  const value = rows.find((row) => !excluded.has(String(row.id)))?.value
  if (value === null || value === undefined) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/** The first `limit` ids of `rows` (read `excluded.size` past the limit) that are not excluded:
 *  an exclusion list is never bound into the statement, so its size is unbounded (PF3). */
function withoutExcludedIds(rows: readonly { id?: unknown }[], excluded: ReadonlySet<string>, limit: number): string[] {
  return rows.map((row) => String(row.id)).filter((id) => !excluded.has(id)).slice(0, limit)
}

function isLookupKind(kind: ReadModelListKind) {
  return readModelListQueryKinds.includes(kind)
}
