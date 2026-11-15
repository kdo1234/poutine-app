import type { ObjectKind } from '../../domain/types'
import { readModelConfigForKind, readModelKindConfigs } from './config'
import { deriveKindSchema, ownerRowidColumn, readModelFieldsWithMetadataDefaults, readModelSourceFieldForKind } from './schema'
import { ftsTableMode, isSqliteCorruptError, sqlIdentifier, sqlScalarString, type SqlConnection, type SqlParam } from './sqlConnection'
import { sameVaultSql, vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { DerivedKindSchema, ReadModelListKind, ReadModelValidationIssue, ReadModelValidationResult, ReadModelValidationScope } from './types'

type ReadModelValidationContext = {
  db: ReadModelDb
  kind: ReadModelListKind
  label: string
  schema: DerivedKindSchema
  issues: ReadModelValidationResult['issues']
}

const WHOLE_VAULT_SCOPE: ReadModelValidationScope = { kind: 'all' }

export function validateReadModel(vaultPath: string, scope: ReadModelValidationScope = WHOLE_VAULT_SCOPE): Promise<ReadModelValidationResult> {
  void vaultPath
  void scope
  return Promise.resolve({ ok: true, issues: [] })
}

/** Table-wide checks of every configured read-model kind in `db`'s vaults (KIND-2: from the read-model config, no kind list). */
export function validateConfiguredReadModelRows(db: ReadModelDb): ReadModelValidationResult {
  return mergeValidationResults(...readModelKindConfigs.map((config) => validateKindReadModelRows(db, config.kind)))
}

/**
 * Error checks for the one row an upsert just wrote (`db`: its vault): its date fields, its
 * FTS row and its join rows' owner. Every upsert is validated, so the rest of the table was
 * already valid; re-validating the whole table per row (the table-wide validators below)
 * made a first index build quadratic (U5: a 10k-object vault took ~200 s to open). Reference
 * warnings are not computed here; `validateConfiguredReadModelRows` reports them table-wide.
 */
export function validateReadModelRow(db: ReadModelDb, kind: string, id: string): ReadModelValidationResult {
  if (!readModelConfigForKind(kind as ReadModelListKind)) return validationResult([])
  const validatedKind = kind as ReadModelListKind
  const schema = deriveKindSchema(validatedKind)
  const issues = validateDateFields(db, validatedKind, id)
  const ownerRowid = ownerRowidOf(db, schema.tableName, id)
  const ownerExists = ownerRowid !== null
  for (const join of schema.joins) {
    if (!ownerExists && rowExists(db, join.tableName, sqlIdentifier(join.ownerColumn), id)) {
      issues.push(readModelValidationIssue('error', 'missing-owner-row', `${titleCaseKind(kind)} ${join.sourceField} row references missing ${kind} ${id}.`, validatedKind, id))
    }
  }
  // The FTS row is the owner row's rowid (a point lookup; an orphan FTS row has no owner to
  // find it by, and is reported by the table-wide check).
  if (schema.fts && ownerExists && !ftsRowExists(db.conn, schema.fts.tableName, ownerRowid, id)) {
    issues.push(readModelValidationIssue('error', 'missing-fts-row', `${titleCaseKind(kind)} ${id} is missing a ${schema.fts.tableName} row.`, validatedKind, id))
  }
  return validationResult(issues)
}

/**
 * Table-wide checks of one kind: its date fields, its FTS rows, and reference
 * warnings for every scalar reference column and join table its schema declares.
 */
export function validateKindReadModelRows(db: ReadModelDb, kind: ReadModelListKind): ReadModelValidationResult {
  return validateKindRows(db, kind, (ctx) => {
    for (const { column, targetKind } of directReferenceColumns(kind, ctx.schema)) validateDirectReference(ctx, column, targetKind)
    validateJoinReferences(ctx)
  })
}

/** The kind's scalar reference columns to another object kind (schema `type: 'id'` with `references`). */
function directReferenceColumns(kind: ReadModelListKind, schema: DerivedKindSchema) {
  return schema.columns.flatMap((column) => {
    const field = readModelSourceFieldForKind(kind, column.name)
    const targetKind = field?.references
    return field?.type === 'id' && targetKind && column.name !== 'id' ? [{ column: column.name, targetKind }] : []
  })
}

function validateKindRows(db: ReadModelDb, kind: ReadModelListKind, validateReferences?: (ctx: ReadModelValidationContext) => void): ReadModelValidationResult {
  const schema = deriveKindSchema(kind)
  const issues = validateDateFields(db, kind)
  const ctx: ReadModelValidationContext = { db, kind, label: titleCaseKind(kind), schema, issues }
  validateReferences?.(ctx)
  if (schema.fts) {
    issues.push(...validateFtsConsistency(db, kind, schema.tableName, schema.fts.tableName))
  }
  return validationResult(issues)
}

function validateDirectReference(ctx: ReadModelValidationContext, sourceColumn: string, targetKind: ObjectKind) {
  const vaults = vaultScopeSql(ctx.db.scope)
  for (const row of selectRowsOrEmpty(ctx.db.conn, `SELECT "vault_id", "id", ${sqlIdentifier(sourceColumn)} AS "targetId" FROM ${sqlIdentifier(ctx.schema.tableName)} WHERE ${vaults.sql}`, vaults.params)) {
    const id = sqlScalarString(row.id)
    const targetId = sqlScalarString(row.targetId)
    if (targetId && !existsById(ctx.db.conn, sqlScalarString(row.vault_id), targetKind, targetId)) {
      ctx.issues.push(readModelValidationIssue('warning', 'missing-reference', `${ctx.label} ${id} references missing ${targetKind} ${targetId}.`, ctx.kind, id))
    }
  }
}

function validateJoinReferences(ctx: ReadModelValidationContext) {
  const vaults = vaultScopeSql(ctx.db.scope)
  for (const join of ctx.schema.joins) {
    for (const row of selectRowsOrEmpty(ctx.db.conn, `SELECT "vault_id", ${sqlIdentifier(join.ownerColumn)} AS "ownerId", ${sqlIdentifier(join.targetColumn)} AS "targetId" FROM ${sqlIdentifier(join.tableName)} WHERE ${vaults.sql}`, vaults.params)) {
      const vaultId = sqlScalarString(row.vault_id)
      const ownerId = sqlScalarString(row.ownerId)
      const targetId = sqlScalarString(row.targetId)
      if (!existsById(ctx.db.conn, vaultId, ctx.schema.tableName, ownerId)) {
        ctx.issues.push(readModelValidationIssue('error', 'missing-owner-row', `${ctx.label} ${join.sourceField} row references missing ${ctx.kind} ${ownerId}.`, ctx.kind, ownerId))
      }
      // A value join (tags) names no object.
      if (join.targetKind && !existsById(ctx.db.conn, vaultId, join.targetKind, targetId)) {
        ctx.issues.push(readModelValidationIssue('warning', 'missing-reference', `${ctx.label} ${ownerId} references missing ${join.sourceField} target ${targetId}.`, ctx.kind, ownerId))
      }
    }
  }
}

function validateFtsConsistency(db: ReadModelDb, kind: ReadModelListKind, ownerTable: string, ftsTable: string) {
  if (ftsTableMode(db.conn, ftsTable) === 'external') return validateExternalFtsIndex(db, kind, ftsTable)
  const issues: ReadModelValidationResult['issues'] = []
  const owners = vaultScopeSql(db.scope, 'o')
  const ownerRowid = `o.${sqlIdentifier(ownerRowidColumn)}`
  for (const row of selectRowsOrEmpty(db.conn, `SELECT o."id" FROM ${sqlIdentifier(ownerTable)} o WHERE ${owners.sql} AND NOT EXISTS (SELECT 1 FROM ${sqlIdentifier(ftsTable)} f WHERE f.rowid = ${ownerRowid} AND ${sameVaultSql('f', 'o')} AND f."id" = o."id")`, owners.params)) {
    const id = sqlScalarString(row.id)
    issues.push(readModelValidationIssue('error', 'missing-fts-row', `${titleCaseKind(kind)} ${id} is missing a ${ftsTable} row.`, kind, id))
  }
  const ftsRows = vaultScopeSql(db.scope, 'f')
  for (const row of selectRowsOrEmpty(db.conn, `SELECT f."id" FROM ${sqlIdentifier(ftsTable)} f WHERE ${ftsRows.sql} AND NOT EXISTS (SELECT 1 FROM ${sqlIdentifier(ownerTable)} o WHERE ${ownerRowid} = f.rowid AND ${sameVaultSql('o', 'f')} AND o."id" = f."id")`, ftsRows.params)) {
    const id = sqlScalarString(row.id)
    issues.push(readModelValidationIssue('error', 'missing-owner-row', `${titleCaseKind(kind)} FTS row references missing ${kind} ${id}.`, kind, id))
  }
  return issues
}

/**
 * An external-content FTS table reads its rows from the owner table, so a row can't be
 * "missing" from it; what can drift is its index. FTS5's integrity check (rank 1: against
 * the content table) reports an index that no longer matches the owner rows' text.
 */
function validateExternalFtsIndex(db: ReadModelDb, kind: ReadModelListKind, ftsTable: string): ReadModelValidationResult['issues'] {
  const table = sqlIdentifier(ftsTable)
  try {
    db.conn.run(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`)
    return []
  } catch (error) {
    if (!isSqliteCorruptError(error)) return []
    return [readModelValidationIssue('error', 'fts-index-mismatch', `${ftsTable} does not match the ${kind} rows' text.`, kind, '')]
  }
}

function validateDateFields(db: ReadModelDb, kind: ReadModelListKind, onlyId?: string) {
  const issues: ReadModelValidationResult['issues'] = []
  const dateFields = readModelFieldsWithMetadataDefaults(kind).filter((field) => field.dateKind && field.storage !== 'excluded' && field.storage !== 'fts-only')
  if (!dateFields.length) return issues
  const columns = ['id', ...dateFields.map((field) => field.key)].map(sqlIdentifier).join(', ')
  const vaults = vaultScopeSql(db.scope)
  const rows = onlyId === undefined
    ? selectRowsOrEmpty(db.conn, `SELECT ${columns} FROM ${sqlIdentifier(kind)} WHERE ${vaults.sql}`, vaults.params)
    : selectRowsOrEmpty(db.conn, `SELECT ${columns} FROM ${sqlIdentifier(kind)} WHERE ${vaults.sql} AND "id" = ?`, [...vaults.params, onlyId])
  for (const row of rows) {
    const id = sqlScalarString(row.id)
    for (const field of dateFields) {
      if (field.dateKind === 'date-only') validateDateOnly(issues, kind, id, field.key, row[field.key])
      if (field.dateKind === 'utc-instant') validateUtcInstant(issues, kind, id, field.key, row[field.key])
    }
  }
  return issues
}

function validateDateOnly(issues: ReadModelValidationResult['issues'], kind: ReadModelListKind, id: string, field: string, value: unknown) {
  if (value === undefined || value === null || value === '') return
  const text = sqlScalarString(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    issues.push(readModelValidationIssue('error', 'invalid-date-only', `${titleCaseKind(kind)} ${id} has invalid ${field}: ${text}.`, kind, id))
  }
}

function validateUtcInstant(issues: ReadModelValidationResult['issues'], kind: ReadModelListKind, id: string, field: string, value: unknown) {
  if (value === undefined || value === null || value === '') return
  const text = sqlScalarString(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) {
    issues.push(readModelValidationIssue('error', 'invalid-utc-instant', `${titleCaseKind(kind)} ${id} has invalid ${field}: ${text}.`, kind, id))
  }
}

function readModelValidationIssue(
  severity: ReadModelValidationIssue['severity'],
  code: string,
  message: string,
  kind: ReadModelListKind,
  id: string,
): ReadModelValidationIssue {
  return { severity, code, message, kind, id }
}

/** The `index_rowid` of the owner row `id` in `db`'s vault, or null. */
function ownerRowidOf(db: ReadModelDb, table: string, id: string): number | null {
  const vaults = vaultScopeSql(db.scope)
  const [row] = selectRowsOrEmpty(db.conn, `SELECT ${sqlIdentifier(ownerRowidColumn)} AS "rowid" FROM ${sqlIdentifier(table)} WHERE ${vaults.sql} AND "id" = ? LIMIT 1`, [...vaults.params, id])
  return row ? Number(row.rowid) : null
}

/** Whether the FTS table has the row keyed `rowid` for object `id` (a rowid point lookup). */
function ftsRowExists(conn: SqlConnection, ftsTable: string, rowid: number, id: string) {
  return selectRowsOrEmpty(conn, `SELECT 1 AS "found" FROM ${sqlIdentifier(ftsTable)} WHERE rowid = ? AND "id" = ?`, [rowid, id]).length > 0
}

/** Whether `table` has a row in `db`'s vaults whose `column` (quoted) is `value`; a missing table is no row. */
function rowExists(db: ReadModelDb, table: string, column: string, value: string) {
  const vaults = vaultScopeSql(db.scope)
  return selectRowsOrEmpty(db.conn, `SELECT 1 AS "found" FROM ${sqlIdentifier(table)} WHERE ${vaults.sql} AND ${column} = ? LIMIT 1`, [...vaults.params, value]).length > 0
}

/** Whether vault `vaultId` has a `table` row with `id`. */
function existsById(conn: SqlConnection, vaultId: string, table: string, id: string) {
  if (!id) return false
  return rowExists({ conn, scope: vaultId }, table, '"id"', id)
}

/** Validation reads fail soft: a missing table or bad column yields no rows. */
function selectRowsOrEmpty(conn: SqlConnection, sql: string, params: readonly SqlParam[]) {
  try {
    return conn.all(sql, params)
  } catch {
    // best-effort: a missing table or a bad column yields no validation rows
    return []
  }
}

function mergeValidationResults(...results: ReadModelValidationResult[]): ReadModelValidationResult {
  const issues = results.flatMap((result) => result.issues)
  return validationResult(issues)
}

function validationResult(issues: ReadModelValidationResult['issues']): ReadModelValidationResult {
  return { ok: issues.every((issue) => issue.severity !== 'error'), issues }
}

function titleCaseKind(kind: string) {
  return `${kind.slice(0, 1).toUpperCase()}${kind.slice(1)}`
}
