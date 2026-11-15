import { objectSchemas } from '../../domain/objectSchemas'
import { isObjectKind } from '../../domain/objectKindConfig'
import { readModelKindConfigs } from './config'
import { recursiveCteDepthCap } from './recursiveCte'
import { deriveKindSchema } from './schema'
import { sqlIdentifier } from './sqlConnection'
import { placeholders } from './sqlInList'
import { sameVaultSql, vaultRowKey, vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ReadModelListKind } from './types'
import { pushToMapList } from '../../domain/mapList'

// Parent/child hierarchies within one kind (task → parent task, project →
// parent project), walked in SQL by recursive CTEs over the kind's
// self-referencing parent column. The column comes from schema metadata (the
// scalar `id` field whose `references` is the kind itself), so a new kind
// with a parent field is covered without code here. Archived objects are part
// of the hierarchy. Both walks are bounded, stop on cycles and stay inside the
// starting object's vault.

const defaultAncestorDepth = recursiveCteDepthCap
const defaultDescendantLimit = 10_000

/** The kind's self-referencing parent column in the read model, or null. */
export function selfParentColumn(kind: ReadModelListKind): string | null {
  if (!isObjectKind(kind) || !readModelKindConfigs.some((config) => config.kind === kind)) return null
  const field = objectSchemas[kind].fields.find((candidate) => candidate.type === 'id' && candidate.references === kind)
  if (!field) return null
  return deriveKindSchema(kind).columns.some((column) => column.name === field.key) ? field.key : null
}

/** Ids above `id` (parent first, then its parent, …), stopping at a cycle or after `maxDepth` levels. */
export function queryObjectAncestorIds({ conn, scope }: ReadModelDb, kind: ReadModelListKind, id: string, options: { maxDepth?: number } = {}): string[] {
  const column = selfParentColumn(kind)
  const start = id.trim()
  if (!column || !start) return []
  const table = sqlIdentifier(deriveKindSchema(kind).tableName)
  const parent = sqlIdentifier(column)
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? defaultAncestorDepth))
  const vaults = vaultScopeSql(scope, 'o')
  const rows = conn.all(`WITH RECURSIVE "ancestors"("vault_id", "id", "depth") AS (
    SELECT o."vault_id", o.${parent}, 1 FROM ${table} o WHERE ${vaults.sql} AND o."id" = ? AND coalesce(o.${parent}, '') <> ''
    UNION
    SELECT o."vault_id", o.${parent}, a."depth" + 1 FROM ${table} o JOIN "ancestors" a ON ${sameVaultSql('o', 'a')} AND o."id" = a."id"
      WHERE coalesce(o.${parent}, '') <> '' AND a."depth" < ?
  ) SELECT "id", MIN("depth") AS "depth" FROM "ancestors" GROUP BY "id" ORDER BY "depth"`, [...vaults.params, start, maxDepth])
  return rows.map((row) => String(row.id)).filter((ancestor) => ancestor !== start)
}

/** Ids below `id` (children, grandchildren, …), at most `limit`. */
export function queryObjectDescendantIds({ conn, scope }: ReadModelDb, kind: ReadModelListKind, id: string, options: { limit?: number } = {}): string[] {
  const column = selfParentColumn(kind)
  const start = id.trim()
  if (!column || !start) return []
  const table = sqlIdentifier(deriveKindSchema(kind).tableName)
  const parent = sqlIdentifier(column)
  const limit = Math.max(1, Math.floor(options.limit ?? defaultDescendantLimit))
  const vaults = vaultScopeSql(scope, 'o')
  const rows = conn.all(`WITH RECURSIVE "descendants"("vault_id", "id", "depth") AS (
    SELECT o."vault_id", o."id", 1 FROM ${table} o WHERE ${vaults.sql} AND o.${parent} = ?
    UNION
    SELECT o."vault_id", o."id", d."depth" + 1 FROM ${table} o JOIN "descendants" d ON ${sameVaultSql('o', 'd')} AND o.${parent} = d."id"
      WHERE d."depth" < ${recursiveCteDepthCap}
  ) SELECT DISTINCT "id" FROM "descendants" WHERE "id" <> ? ORDER BY "id" LIMIT ?`, [...vaults.params, start, start, limit])
  return rows.map((row) => String(row.id))
}

/** How many levels sit below `id` (0 for a leaf), from one bounded recursive walk. */
export function queryObjectSubtreeHeight({ conn, scope }: ReadModelDb, kind: ReadModelListKind, id: string): number {
  const column = selfParentColumn(kind)
  const start = id.trim()
  if (!column || !start) return 0
  const table = sqlIdentifier(deriveKindSchema(kind).tableName)
  const parent = sqlIdentifier(column)
  const vaults = vaultScopeSql(scope, 'o')
  const rows = conn.all(`WITH RECURSIVE "descendants"("vault_id", "id", "depth") AS (
    SELECT o."vault_id", o."id", 1 FROM ${table} o WHERE ${vaults.sql} AND o.${parent} = ?
    UNION
    SELECT o."vault_id", o."id", d."depth" + 1 FROM ${table} o JOIN "descendants" d ON ${sameVaultSql('o', 'd')} AND o.${parent} = d."id"
      WHERE d."depth" < ${recursiveCteDepthCap}
  ) SELECT coalesce(MAX("depth"), 0) AS "height" FROM "descendants"`, [...vaults.params, start])
  return Number(rows[0]?.height ?? 0)
}

/**
 * Each listed object's ancestor labels, root first (A9: a search or filtered result shows where it
 * sits instead of posing as a root), from one recursive query for the whole page, keyed by
 * `vaultRowKey(vault, id)`. Bounded and cycle-safe like the walks above: a cycle stops at the
 * depth cap and each ancestor is listed once. An ancestor whose file is missing ends the path.
 */
export function queryObjectAncestorLabels({ conn, scope }: ReadModelDb, kind: ReadModelListKind, ids: readonly string[], labelColumn: string): Map<string, string[]> {
  const column = selfParentColumn(kind)
  const starts = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
  if (!column || starts.length === 0) return new Map()
  const table = sqlIdentifier(deriveKindSchema(kind).tableName)
  const parent = sqlIdentifier(column)
  const label = sqlIdentifier(labelColumn)
  const vaults = vaultScopeSql(scope, 'o')
  const rows = conn.all(`WITH RECURSIVE "ancestors"("vault_id", "start", "id", "depth") AS (
    SELECT o."vault_id", o."id", o.${parent}, 1 FROM ${table} o WHERE ${vaults.sql} AND o."id" IN (${placeholders(starts)}) AND coalesce(o.${parent}, '') <> ''
    UNION
    SELECT a."vault_id", a."start", o.${parent}, a."depth" + 1 FROM ${table} o JOIN "ancestors" a ON ${sameVaultSql('o', 'a')} AND o."id" = a."id"
      WHERE coalesce(o.${parent}, '') <> '' AND a."depth" < ${recursiveCteDepthCap}
  ) SELECT a."vault_id", a."start", MIN(a."depth") AS "depth", p.${label} AS "label"
    FROM "ancestors" a JOIN ${table} p ON ${sameVaultSql('p', 'a')} AND p."id" = a."id"
    WHERE a."id" <> a."start"
    GROUP BY a."vault_id", a."start", a."id"
    ORDER BY a."vault_id", a."start", "depth" DESC`, [...vaults.params, ...starts])
  const paths = new Map<string, string[]>()
  for (const row of rows) {
    const key = vaultRowKey(String(row.vault_id), String(row.start))
    pushToMapList(paths, key, String(row.label ?? ''))
  }
  return paths
}
