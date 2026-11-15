import { readModelConfigForKind } from './config'
import { readModelTitleText } from './listSql'
import { deleteFileLinkRows, upsertFileLinkRows } from './fileLinks'
import { deleteObjectRefRows, upsertObjectRefRows } from './objectRefs'
import { extractObjectBodyLinkLines } from './objectLinks'
import { kindIndexExtras } from './kindIndexExtras.generated'
import { deriveKindSchema, ownerRowidColumn, readModelFtsColumnNames, readModelStoredSortKeys, readModelStoredTitleSource, titleFoldColumn } from './schema'
import { readModelTitleSourceColumns } from './listSqlHelpers'
import { deleteSearchWords, upsertSearchWords } from './searchWords'
import { searchNormalForm } from '../../domain/textFold'
import { ftsTableMode, sqlIdentifier, sqlScalarString, type SqlValue } from './sqlConnection'
import { validateReadModelRow } from './validation'
import { vaultIdColumn, vaultScopeSql, writeScope, type VaultWriteDb } from './vaultScope'
import { foldNameForComparison } from '../../domain/nameFolding'
import type { DerivedColumn, DerivedFtsTable, ReadModelListKind } from './types'
import { placeholders } from './sqlInList'

type ObjectReadModelKind = Exclude<ReadModelListKind, 'chat'>

export function isObjectReadModelKind(kind: string): kind is ObjectReadModelKind {
  return kind !== 'chat' && Boolean(readModelConfigForKind(kind as ReadModelListKind))
}

/**
 * Writes `record`'s read-model rows (owner, joins, FTS, links, refs, person index) in
 * `target`'s vault, as one transaction (a savepoint inside a batch's transaction). `path`
 * is the object's vault-relative file path. The schema is installed once when the database
 * opens (`openPoutineIndex`); a write never runs DDL (it would invalidate every reader's
 * prepared statements).
 */
export function upsertReadModelRows(target: VaultWriteDb, kind: ObjectReadModelKind, record: object, path: string) {
  const { conn, vaultId } = target
  conn.transaction(() => {
    const recordValues = record as Record<string, unknown>
    const schema = deriveKindSchema(kind)
    const id = sqlScalarString(recordValues.id)
    const columns = schema.columns.map((column) => column.name)
    // The text the FTS tables index is NFC (FR43), in the owner row too: an external-content
    // table's index and integrity check read the owner row's text.
    const ftsColumnSet = new Set(schema.fts?.columns ?? [])
    const values = schema.columns.map((column) => column.name === 'path' ? path : searchIndexValue(ftsColumnSet.has(column.name), sqliteValue(recordValues[column.name]) ?? columnDefault(column)))
    const rowValues = Object.fromEntries(columns.map((column, index) => [column, values[index]]))
    const sortKeys = readModelStoredSortKeys(kind)
    // The record supplies what the owner row does not store (an FTS-only text the embedding hash covers).
    const storedValues = sortKeys.map((key) => key.value({ ...recordValues, ...rowValues }))
    // The folded title reads the stored title of a body-titled kind (a note's first line, PF1).
    const titleText = readModelTitleText(kind, { ...rowValues, ...Object.fromEntries(sortKeys.map((key, index) => [key.column, storedValues[index]])) })
    const titleFold = foldNameForComparison(titleText)
    const derivedColumns = [titleFoldColumn, ...sortKeys.map((key) => key.column)]
    const ownerColumns = [vaultIdColumn, ...columns, ...derivedColumns]
    const ftsMode = schema.fts ? ftsTableMode(conn, schema.fts.tableName) : null
    // An external-content FTS row is removed with the text it was indexed from: the owner
    // row's current text, read before the upsert replaces it.
    if (schema.fts && ftsMode === 'external') removeExternalFtsRow(target, schema.tableName, schema.fts, id)
    // An upsert, not a replace: the row keeps its `index_rowid`, which keys its FTS row.
    const owner = conn.get(
      `INSERT INTO ${sqlIdentifier(schema.tableName)} (${ownerColumns.map(sqlIdentifier).join(', ')}) VALUES (${placeholders(ownerColumns)}) ON CONFLICT (${sqlIdentifier(vaultIdColumn)}, "id") DO UPDATE SET ${[...columns.filter((column) => column !== 'id'), ...derivedColumns].map((column) => `${sqlIdentifier(column)} = excluded.${sqlIdentifier(column)}`).join(', ')} RETURNING ${sqlIdentifier(ownerRowidColumn)} AS "rowid"`,
      [vaultId, ...values, titleFold, ...storedValues],
    )
    const ownerRowid = Number(owner?.rowid)

    for (const join of schema.joins) {
      conn.run(`DELETE FROM ${sqlIdentifier(join.tableName)} WHERE "vault_id" = ? AND ${sqlIdentifier(join.ownerColumn)} = ?`, [vaultId, id])
      // Tags are case-insensitive: a value join holds them in lower case.
      const targets = join.targetKind ? normalizedReferenceList(recordValues[join.sourceField]) : normalizedReferenceList(recordValues[join.sourceField]).map((tag) => tag.toLowerCase())
      for (const targetId of targets) {
        conn.run(
          `INSERT OR IGNORE INTO ${sqlIdentifier(join.tableName)} ("vault_id", ${sqlIdentifier(join.ownerColumn)}, ${sqlIdentifier(join.targetColumn)}) VALUES (?, ?, ?)`,
          [vaultId, id, targetId],
        )
      }
    }

    if (schema.fts && ftsMode) {
      const ftsColumns = schema.fts.columns
      // Rowid point operations: the FTS row's rowid is the owner row's.
      if (ftsMode !== 'external') conn.run(`DELETE FROM ${sqlIdentifier(schema.fts.tableName)} WHERE rowid = ?`, [ownerRowid])
      // External content: index exactly the text the owner row now holds (its 'delete' later
      // passes that same text back).
      const ownerValues: Record<string, unknown> = { ...rowValues, ...Object.fromEntries(sortKeys.map((key, index) => [key.column, storedValues[index]])) }
      const ftsValues = ftsMode === 'external'
        ? ftsColumns.map((column) => (ownerValues[column] ?? null) as SqlValue)
        : ftsColumns.map((column) => searchNormalForm(sqlScalarString(recordValues[column])))
      conn.run(
        `INSERT INTO ${sqlIdentifier(schema.fts.tableName)} (rowid, "vault_id", "id", ${ftsColumns.map(sqlIdentifier).join(', ')}) VALUES (?, ?, ?, ${placeholders(ftsColumns)})`,
        [ownerRowid, vaultId, id, ...ftsValues],
      )
    }
    upsertSearchWords(target, kind, id, searchWordsText(kind, titleText, { ...recordValues, ...rowValues }))

    upsertObjectRefRows(target, kind, recordValues, extractObjectBodyLinkLines(kind, recordValues))
    upsertFileLinkRows(target, kind, recordValues, path)
    kindIndexExtras[kind]?.upsert?.(target, recordValues)

    const validation = validateReadModelRow(writeScope(target), kind, id)
    const error = validation.issues.find((issue) => issue.severity === 'error')
    if (error) throw new Error(error.message)
  })
}

/** Deletes the read-model rows of the `kind` object `input` names (by id, or by vault-relative path) in `target`'s vault. */
export function deleteReadModelRows(target: VaultWriteDb, kind: ObjectReadModelKind, input: { id?: string; path?: string }) {
  const { conn, vaultId } = target
  conn.transaction(() => {
    const schema = deriveKindSchema(kind)
    const owner = input.id ? ownerRow(target, schema.tableName, '"id"', input.id) : ownerRow(target, schema.tableName, '"path"', input.path)
    const id = input.id ?? owner?.id ?? ''
    if (!id) return
    for (const join of schema.joins) {
      conn.run(`DELETE FROM ${sqlIdentifier(join.tableName)} WHERE "vault_id" = ? AND ${sqlIdentifier(join.ownerColumn)} = ?`, [vaultId, id])
    }
    if (schema.fts && owner) {
      const mode = ftsTableMode(conn, schema.fts.tableName)
      if (mode === 'external') removeExternalFtsRow(target, schema.tableName, schema.fts, id)
      else if (mode) conn.run(`DELETE FROM ${sqlIdentifier(schema.fts.tableName)} WHERE rowid = ?`, [owner.rowid])
    }
    deleteObjectRefRows(target, id)
    deleteFileLinkRows(target, id)
    kindIndexExtras[kind]?.remove?.(target, id)
    deleteSearchWords(target, kind, id)
    conn.run(`DELETE FROM ${sqlIdentifier(schema.tableName)} WHERE "vault_id" = ? AND "id" = ?`, [vaultId, id])
  })
}

/**
 * Removes the external-content FTS entry of the owner row `id` (if any) with FTS5's 'delete'
 * command, passing the text the row holds now — the text it was indexed from. Must run before
 * the owner row changes or goes.
 */
export function removeExternalFtsRow({ conn, vaultId }: VaultWriteDb, ownerTable: string, fts: DerivedFtsTable, id: string) {
  const vaults = vaultScopeSql(vaultId)
  const current = conn.get(
    `SELECT ${sqlIdentifier(ownerRowidColumn)} AS "rowid", "vault_id", "id", ${fts.columns.map(sqlIdentifier).join(', ')} FROM ${sqlIdentifier(ownerTable)} WHERE ${vaults.sql} AND "id" = ?`,
    [...vaults.params, id],
  )
  if (!current) return
  const table = sqlIdentifier(fts.tableName)
  conn.run(
    `INSERT INTO ${table} (${table}, rowid, "vault_id", "id", ${fts.columns.map(sqlIdentifier).join(', ')}) VALUES ('delete', ?, ?, ?, ${placeholders(fts.columns)})`,
    [current.rowid ?? null, current.vault_id ?? null, current.id ?? null, ...fts.columns.map((column) => current[column] ?? null)],
  )
}

/**
 * Indexes the external-content FTS entry of the owner row `id` from the text the owner row holds
 * now (the text a later `removeExternalFtsRow` passes back). Runs after the owner row is written.
 */
export function addExternalFtsRow({ conn, vaultId }: VaultWriteDb, ownerTable: string, fts: DerivedFtsTable, id: string) {
  const vaults = vaultScopeSql(vaultId)
  const current = conn.get(
    `SELECT ${sqlIdentifier(ownerRowidColumn)} AS "rowid", "vault_id", "id", ${fts.columns.map(sqlIdentifier).join(', ')} FROM ${sqlIdentifier(ownerTable)} WHERE ${vaults.sql} AND "id" = ?`,
    [...vaults.params, id],
  )
  if (!current) return
  conn.run(
    `INSERT INTO ${sqlIdentifier(fts.tableName)} (rowid, "vault_id", "id", ${fts.columns.map(sqlIdentifier).join(', ')}) VALUES (?, ?, ?, ${placeholders(fts.columns)})`,
    [current.rowid ?? null, current.vault_id ?? null, current.id ?? null, ...fts.columns.map((column) => current[column] ?? null)],
  )
}

/** The owner row (id and FTS rowid) whose `column` (quoted) is `value` in the target's vault. */
function ownerRow({ conn, vaultId }: VaultWriteDb, table: string, column: string, value: string | undefined) {
  if (!value) return undefined
  const vaults = vaultScopeSql(vaultId)
  const row = conn.get(`SELECT "id", ${sqlIdentifier(ownerRowidColumn)} AS "rowid" FROM ${sqlIdentifier(table)} WHERE ${vaults.sql} AND ${column} = ?`, [...vaults.params, value])
  return row ? { id: sqlScalarString(row.id), rowid: Number(row.rowid) } : undefined
}

/** An owner value as the search index holds it: an FTS column's text NFC-normalised (FR43). */
function searchIndexValue(ftsColumn: boolean, value: SqlValue): SqlValue {
  return ftsColumn && typeof value === 'string' ? searchNormalForm(value) : value
}

/**
 * The word index's text of a `kind` object (searchWords.ts): its display title, and its other
 * searchable text (its search or FTS columns other than the ones its title shows), NFC-normalised (FR43).
 */
export function searchWordsText(kind: ReadModelListKind, title: string, values: Readonly<Record<string, unknown>>): { title: string; body: string } {
  // A title derived from the body (a note's first line) leaves the whole body in the body column.
  const titleColumns = new Set(readModelStoredTitleSource(kind) ? [] : readModelTitleSourceColumns(kind))
  const bodyColumns = (readModelConfigForKind(kind)?.searchColumns ?? readModelFtsColumnNames(kind)).filter((column) => !titleColumns.has(column))
  return {
    title: searchNormalForm(title),
    body: searchNormalForm(bodyColumns.map((column) => sqlScalarString(values[column])).filter(Boolean).join('\n')),
  }
}

function normalizedReferenceList(value: unknown) {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.map((item) => String(item).trim()).filter(Boolean)))
}

/**
 * The value a NOT NULL column with a default takes for an absent field (what `INSERT OR
 * REPLACE` substituted; an upsert must name it). Null otherwise.
 */
function columnDefault(column: DerivedColumn): SqlValue {
  if (!column.notNull || column.defaultSql === undefined) return null
  const quoted = /^'([\s\S]*)'$/u.exec(column.defaultSql)
  return quoted ? (quoted[1] ?? '').replaceAll("''", "'") : Number(column.defaultSql)
}

function sqliteValue(value: unknown): SqlValue {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return null
  return JSON.stringify(value)
}
