import { unknownScalarText } from '../../domain/unknownText'
import { readModelKindConfigs } from './config'
import { ownerTableName } from './schema'
import { sqlIdentifier, tableColumnNames } from './sqlConnection'
import { vaultIdColumn, vaultScopeSql, type ReadModelDb } from './vaultScope'
import { logRuntimeError } from '../logger'
import { uniqueSorted } from '../../domain/uniqueSorted'

// Metadata reads over the index (READ-4: SQL stays in the read-model owner), run through
// the read-model client's `indexTableCounts` / `indexTableNames` / `countRowsWhereEquals`
// operations: owner-table row counts for boot diagnostics, the table list for the SQL
// panel's picker, and a join-table count that gates a delete. Counts are scoped to the
// read's vaults.

/**
 * Row counts of every read-model owner table (one per configured kind, derived
 * from the read-model config, so a new kind is counted without editing a list),
 * for the boot diagnostics that flag a suspiciously sparse persisted index.
 * `-1` marks a table that could not be read.
 */
export function indexMetadataTableCounts(db: ReadModelDb): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const config of readModelKindConfigs) {
    const table = ownerTableName(config.kind)
    counts[table] = countScopedRows(db, table) ?? -1
  }
  return counts
}

function countScopedRows({ conn, scope }: ReadModelDb, table: string, where?: { column: string; value: string }): number | null {
  try {
    const vaults = vaultScopeSql(scope)
    const filter = where ? ` AND ${sqlIdentifier(where.column)} = ?` : ''
    const row = conn.get(`select count(*) as "count" from ${sqlIdentifier(table)} where ${vaults.sql}${filter}`, [...vaults.params, ...(where ? [where.value] : [])])
    const count = Number(row?.count ?? 0)
    return Number.isFinite(count) ? count : null
  } catch (error) {
    logRuntimeError('index.table_count_read_failed', error)
    return null
  }
}

/** Names of the index's tables (the SQL panel's table picker); [] when unreadable. */
export function indexMetadataTableNames({ conn }: ReadModelDb): string[] {
  try {
    // The device index service attaches its app-local stores (usage, embeddings): their
    // tables are listed too (queried unqualified, the names are unique).
    const schemas = conn.all('pragma database_list').map((row) => unknownScalarText(row.name)).filter((name) => name && name !== 'temp')
    const names = schemas.flatMap((schema) => conn.all(`select name from ${sqlIdentifier(schema)}.sqlite_master where type = 'table' and name not like 'sqlite_%'`)
      .map((row) => unknownScalarText(row.name))
      .filter(Boolean))
    return uniqueSorted(names)
  } catch (error) {
    logRuntimeError('index.table_names_read_failed', error)
    return []
  }
}

/** Rows of `table` in the read's vaults whose `column` equals `value`; null when the index
 *  can't answer (a gate on it must then block, READ-2). Table and column are quoted identifiers. */
export function indexMetadataCountRowsWhereEquals(db: ReadModelDb, table: string, column: string, value: string): number | null {
  // Every indexed table is vault-keyed; one that is not cannot answer a scoped count.
  try {
    if (!tableColumnNames(db.conn, table).includes(vaultIdColumn)) return null
  } catch (error) {
    logRuntimeError('index.table_columns_read_failed', error)
    return null
  }
  return countScopedRows(db, table, { column, value })
}
