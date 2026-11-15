import { objectDisplayTitle } from '../domain/objectTitles'
import { objectRelativePath } from '../domain/objectStorage'
import { readModelConfigForKind } from '../services/readModel/config'
import type { ReadModelListQuerySource } from './readModelListRows'
import { rowVaultId } from './rowVaultId'
import { workspaceSearchRow } from '../services/searchRows'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelListKind, ReadModelListRow } from '../services/readModel'
import { scalarText } from '../domain/scalarText'

export function searchRowFromReadModelListRow<K extends ReadModelListKind>(kind: K, row: ReadModelListRow<K>): WorkspaceIndexSearchRow {
  const searchRow = workspaceSearchRow(
    kind,
    row.id,
    readModelSearchTitle(kind, row),
    readModelCreatedAt(row),
    row.updatedAt,
    row.path,
    readModelSearchMeta(kind, row),
  )
  // A merged session row keeps its owning vault (multi-vault M2).
  const vaultId = rowVaultId(row)
  return vaultId ? { ...searchRow, vaultId } : searchRow
}

export function searchRowsFromReadModelListRows<K extends ReadModelListKind>(kind: K, rows: readonly ReadModelListRow<K>[]): WorkspaceIndexSearchRow[] {
  return rows.map((row) => searchRowFromReadModelListRow(kind, row))
}

export function readModelListRowsWithSearchRows<K extends ReadModelListKind>(
  kind: K,
  result: { rows: ReadModelListRow<K>[] } | null | undefined,
) {
  const listRows = result?.rows ?? []
  return {
    listRows,
    searchRows: searchRowsFromReadModelListRows(kind, listRows),
  }
}

export function queryReadModelListRowsWithSearchRows<K extends ReadModelListKind, Input, Result extends { rows: ReadModelListRow<K>[] }>(
  kind: K,
  queryRows: (readModel: ReadModelListQuerySource | null | undefined, input: Input) => Result,
  readModel: ReadModelListQuerySource | null | undefined,
  input: Input,
) {
  const result = queryRows(readModel, input)
  return {
    result,
    ...readModelListRowsWithSearchRows(kind, result),
  }
}

export function readModelListRowsWithSearchRowsAndRecords<K extends ReadModelListKind, Record>(
  kind: K,
  result: { rows: ReadModelListRow<K>[] } | null | undefined,
  toRecord: (row: ReadModelListRow<K>) => Record,
) {
  const lists = readModelListRowsWithSearchRows(kind, result)
  return {
    ...lists,
    records: lists.listRows.map(toRecord),
  }
}

export function queryReadModelListRowsWithSearchRowsAndRecords<K extends ReadModelListKind, Input, Record, Result extends { rows: ReadModelListRow<K>[] }>(
  kind: K,
  queryRows: (readModel: ReadModelListQuerySource | null | undefined, input: Input) => Result,
  readModel: ReadModelListQuerySource | null | undefined,
  input: Input,
  toRecord: (row: ReadModelListRow<K>) => Record,
) {
  const result = queryRows(readModel, input)
  return {
    result,
    ...readModelListRowsWithSearchRowsAndRecords(kind, result, toRecord),
  }
}

/** A list row's field values: the raw SQL row (`fields`), else the row itself (chat). */
function readModelRowValues(row: ReadModelListRow<ReadModelListKind>): Readonly<Record<string, unknown>> {
  const fields = (row as { fields?: Record<string, unknown> }).fields
  return { ...row, ...fields }
}

function readModelSearchTitle<K extends ReadModelListKind>(kind: K, row: ReadModelListRow<K>) {
  return objectDisplayTitle(kind, readModelRowValues(row))
}

/** The created time; a kind without one (chats) maps its update time into `createdAt`. */
function readModelCreatedAt<K extends ReadModelListKind>(row: ReadModelListRow<K>) {
  return (row as { createdAt?: string }).createdAt || row.updatedAt
}

/**
 * The search row's meta line, as in global search SQL: the kind's read-model `globalSearch.meta`
 * field, or the object's canonical vault-relative path (from its id, whatever `row.path` holds).
 */
function readModelSearchMeta<K extends ReadModelListKind>(kind: K, row: ReadModelListRow<K>) {
  const meta = readModelConfigForKind(kind)?.globalSearch?.meta
  const relativePath = objectRelativePath(kind, row.id)
  if (!meta) return relativePath
  const value = readModelRowValues(row)[meta.field]
  const text = scalarText(value)
  return meta.orPath ? text || relativePath : text
}
