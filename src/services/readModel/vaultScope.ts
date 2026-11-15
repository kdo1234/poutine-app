import type { SqlConnection } from './sqlConnection'
import { placeholders } from './sqlInList'

/**
 * Vault scoping of the index (one device index holds every vault's rows).
 *
 * Every indexed table has a `vault_id` column, and every primary key, unique index and
 * lookup index starts with it: object ids are NOT unique across vaults (a copied vault
 * keeps its ids). Writes name one vault (`VaultWriteDb`). Reads name a scope — one vault
 * or a set (`ReadModelDb`) — and apply it through `vaultScopeSql`, the one helper that
 * turns a scope into SQL; a table joined to or correlated with a scoped row matches its
 * vault with `sameVaultSql`. `noBroadScanGuards.test.ts` (READ-4) fails on read-model SQL
 * that filters `vault_id` by hand, and `vaultIsolation.test.ts` fails on any executed read
 * that leaves an indexed table unscoped.
 */

export const vaultIdColumn = 'vault_id'

/** One vault id, or the set of vault ids a read covers. */
export type VaultScope = string | readonly string[]

/** A read: the connection and the vaults it may see. */
export type ReadModelDb = { readonly conn: SqlConnection; readonly scope: VaultScope }

/** A write: the connection and the one vault whose rows it writes. */
export type VaultWriteDb = { readonly conn: SqlConnection; readonly vaultId: string }

export function readModelDb(conn: SqlConnection, scope: VaultScope): ReadModelDb {
  return { conn, scope }
}

/** The read scope of a write target (validation reads what the write just wrote). */
export function writeScope(target: VaultWriteDb): ReadModelDb {
  return { conn: target.conn, scope: target.vaultId }
}

/** The distinct, non-empty vault ids of a scope. */
export function vaultScopeIds(scope: VaultScope): string[] {
  const ids = typeof scope === 'string' ? [scope] : scope
  return [...new Set(ids.filter((id) => typeof id === 'string' && id !== ''))]
}

/**
 * The SQL predicate restricting `alias` (or the unqualified table) to `scope`, with its
 * parameters: `alias."vault_id" = ?` for one vault, `IN (?, …)` for several, `0` (no rows)
 * for an empty scope.
 */
export function vaultScopeSql(scope: VaultScope, alias?: string): { sql: string; params: string[] } {
  const ids = vaultScopeIds(scope)
  const column = alias ? `${alias}."${vaultIdColumn}"` : `"${vaultIdColumn}"`
  if (ids.length === 0) return { sql: '0', params: [] }
  if (ids.length === 1) return { sql: `${column} = ?`, params: ids }
  return { sql: `${column} IN (${placeholders(ids)})`, params: ids }
}

/** SQL: the rows aliased `left` and `right` belong to the same vault (joins and correlated subqueries). */
export function sameVaultSql(left: string, right: string) {
  return `${left}."${vaultIdColumn}" = ${right}."${vaultIdColumn}"`
}

/**
 * SQL: the position of `alias`'s vault in a multi-vault scope (0 for the first, the session's
 * primary): the last sort term of a session read, so rows that tie on every other term keep
 * the vaults' mount order. Null for a one-vault scope. Vault ids are inlined as literals (a
 * sort term carries no parameters).
 */
export function vaultScopeOrderSql(scope: VaultScope, alias: string): string | null {
  const ids = vaultScopeIds(scope)
  if (ids.length < 2) return null
  const literal = (id: string) => `'${id.replaceAll("'", "''")}'`
  return `CASE ${alias}."${vaultIdColumn}" ${ids.map((id, index) => `WHEN ${literal(id)} THEN ${index}`).join(' ')} ELSE ${ids.length} END`
}

/** Whether a read is a session read (an array scope): its list and search rows are tagged with their vault. */
export function isSessionScope(scope: VaultScope): boolean {
  return typeof scope !== 'string'
}

/** `vault|id`: a row key that never mixes two vaults' rows with one id. */
export function vaultRowKey(vaultId: string, id: string) {
  return `${vaultId}\u0000${id}`
}
