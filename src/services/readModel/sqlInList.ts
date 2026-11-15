import type { SqlConnection, SqlParam, SqlRow } from './sqlConnection'

/**
 * The one owner of SQL value lists (PF3; check-concern-owners `sql-in-list`): `?` placeholders
 * for a bounded list, and `sqlInList` for an id list that grows with the vault. It sits beside
 * listSqlHelpers.ts with no read-model imports, so the schema, index and lookup modules (which
 * listSqlHelpers.ts reaches through schema.ts) use it without an import cycle.
 */

/** `?, ?, …` for a bounded list (a row's columns, the window's vaults, a page of ids). An id list
 *  that can grow with the vault goes through `sqlInList` instead (PF3). */
export function placeholders(values: readonly unknown[]) {
  return values.map(() => '?').join(', ')
}

/** Ids per `IN (…)` chunk: far under SQLite's 32,766 bound variables, with room for the rest of the statement. */
export const sqlInListChunk = 900

/** `values` in chunks of `chunk`, in order (the one way to split an id list, PF3). */
export function sqlInListChunks<T>(values: readonly T[], chunk = sqlInListChunk): T[][] {
  const size = Math.max(1, Math.floor(chunk))
  const out: T[][] = []
  for (let start = 0; start < values.length; start += size) out.push(values.slice(start, start + size))
  return out
}

/**
 * The one owner of an `IN (…)` list that can grow with the vault (PF3): runs
 * `${sqlPrefix} IN (?…)${suffix}` once per chunk of `ids`, binding `params` before the chunk
 * and `suffixParams` after it, and returns every chunk's rows in chunk order. An ORDER BY on
 * the listed column over sorted `ids` stays sorted across chunks; any other order, a DISTINCT
 * across chunks, or a LIMIT over the whole list is the caller's to apply to the merged rows.
 */
/**
 * `${columnSql} IN (…)` for a vault-sized id list (PF3). Empty matches nothing (`0`).
 * Chunks over the variable cap are OR-ed. Callers bind `params` in order.
 */
export function sqlInClause(columnSql: string, ids: readonly SqlParam[]): { sql: string; params: SqlParam[] } {
  if (ids.length === 0) return { sql: '0', params: [] }
  const parts = sqlInListChunks(ids).map((part) => `${columnSql} IN (${placeholders(part)})`)
  return { sql: parts.length === 1 ? parts[0] ?? '' : `(${parts.join(' OR ')})`, params: [...ids] }
}

export function sqlInList(
  conn: SqlConnection,
  sqlPrefix: string,
  ids: readonly SqlParam[],
  options: { params?: readonly SqlParam[]; suffix?: string; suffixParams?: readonly SqlParam[]; chunk?: number } = {},
): SqlRow[] {
  return sqlInListChunks(ids, options.chunk).flatMap((part) => conn.all(
    `${sqlPrefix} IN (${placeholders(part)})${options.suffix ?? ''}`,
    [...(options.params ?? []), ...part, ...(options.suffixParams ?? [])],
  ))
}
