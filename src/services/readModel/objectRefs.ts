import { markdownMayContainObjectReference, maxObjectReferenceDepth, objectReferenceIdsInMarkdown } from '../../domain/objectReferenceLinks'
import { isConfiguredObjectId } from '../../domain/objectStorage'
import { vaultScopeSql, type ReadModelDb, type VaultWriteDb } from './vaultScope'
import { sqlInList } from './sqlInList'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { kindDeleteBlockingFields } from '../../domain/kindData'
import { isObjectKind } from '../../domain/objectKindConfig'

// Generic reverse-reference index: object_refs (from_kind, from_id, to_id) holds
// every object id an object references, of any kind and anywhere in its fields —
// schema reference fields (scalar `references` ids and id lists), nested rows
// (paper rows[].objectId, transcript taskSuggestions, …) and markdown
// `poutine://object/…` links. `body_line` is the first line of a link in the
// kind's body or description, and null for a field reference. An id is
// recognized by the configured object id patterns (domain/objectStorage.ts),
// so a new kind is covered without code here.
// Merges and other reference rewrites find every referrer here instead of
// scanning loaded objects; the person merge reads it too.

export const objectRefsTableName = 'object_refs'
/** The (vault, to_id) index: "who references this id" is a seek on it, never a walk of the table. */
export const objectRefsToIdIndex = `idx_${objectRefsTableName}_to_id`

export function objectRefsSchemaSql(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS "${objectRefsTableName}" ("vault_id" TEXT NOT NULL, "from_kind" TEXT NOT NULL, "from_id" TEXT NOT NULL, "to_id" TEXT NOT NULL, "body_line" INTEGER, "counts" INTEGER NOT NULL, PRIMARY KEY ("vault_id", "from_id", "to_id"));`,
    `CREATE INDEX IF NOT EXISTS "${objectRefsToIdIndex}" ON "${objectRefsTableName}" ("vault_id", "to_id");`,
  ]
}


/** A chat's links that block a delete: its project only. Its attachments can be deleted alone, and the chat shows them as missing (R11). */
const nonKindDeleteBlockingFields: Readonly<Record<string, readonly string[]>> = { chat: ['projectId'] }

/** Whether a link held in `field` of a `kind` object blocks deleting its target: `[links] deleteBlockingFields`; absent means every field. */
function objectRefCountsForDelete(kind: string, field: string): boolean {
  const fields = nonKindDeleteBlockingFields[kind] ?? (isObjectKind(kind) ? kindDeleteBlockingFields(kind) : undefined)
  return !fields || fields.includes(field)
}

/** The object ids one field value holds: scalar ids, id lists, nested rows, markdown links. */
function collectObjectReferenceIds(value: unknown, depth: number, found: Set<string>) {
  if (depth > maxObjectReferenceDepth || value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (isConfiguredObjectId(trimmed)) found.add(trimmed)
    else if (markdownMayContainObjectReference(value)) {
      for (const id of objectReferenceIdsInMarkdown(value)) if (isConfiguredObjectId(id)) found.add(id)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectObjectReferenceIds(item, depth + 1, found)
    return
  }
  if (typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) collectObjectReferenceIds(entry, depth + 1, found)
  }
}

/** Every object id `record` references (its own id excluded), sorted, unique. */
export function extractObjectReferenceIds(record: Record<string, unknown>): string[] {
  return [...extractObjectReferenceRows('', record).keys()]
}

/**
 * Every object id `record` references, sorted, with whether the link blocks a delete: true when
 * any field holding the id counts, so a report's `routineId` counts even when its body names the
 * routine too.
 */
function extractObjectReferenceRows(kind: string, record: Record<string, unknown>): Map<string, boolean> {
  const ownId = typeof record.id === 'string' ? record.id : ''
  const counts = new Map<string, boolean>()
  for (const [key, value] of Object.entries(record)) {
    if (key === 'id') continue
    const found = new Set<string>()
    collectObjectReferenceIds(value, 0, found)
    const fieldCounts = objectRefCountsForDelete(kind, key)
    for (const id of found) counts.set(id, fieldCounts || counts.get(id) === true)
  }
  counts.delete(ownId)
  return new Map([...counts].sort(([left], [right]) => compareCodePoints(left, right)))
}

export function upsertObjectRefRows({ conn, vaultId }: VaultWriteDb, kind: string, record: Record<string, unknown>, bodyLines?: ReadonlyMap<string, number>) {
  const id = typeof record.id === 'string' ? record.id : ''
  if (!id) return
  conn.run(`DELETE FROM "${objectRefsTableName}" WHERE "vault_id" = ? AND "from_id" = ?`, [vaultId, id])
  for (const [toId, counts] of extractObjectReferenceRows(kind, record)) {
    const line = bodyLines?.get(toId)
    conn.run(`INSERT OR IGNORE INTO "${objectRefsTableName}" ("vault_id", "from_kind", "from_id", "to_id", "body_line", "counts") VALUES (?, ?, ?, ?, ?, ?)`, [vaultId, kind, id, toId, line === undefined ? null : line, counts ? 1 : 0])
  }
}

export function deleteObjectRefRows({ conn, vaultId }: VaultWriteDb, id: string) {
  if (!id) return
  conn.run(`DELETE FROM "${objectRefsTableName}" WHERE "vault_id" = ? AND "from_id" = ?`, [vaultId, id])
}

export type ObjectReferrer = { kind: string; id: string }

/** Objects that reference any of `ids`, sorted by (kind, id). */
export function queryObjectReferrers({ conn, scope }: ReadModelDb, ids: readonly string[]): ObjectReferrer[] {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return []
  const vaults = vaultScopeSql(scope)
  const referrers = new Map<string, ObjectReferrer>()
  for (const row of sqlInList(conn, `SELECT DISTINCT "from_kind", "from_id" FROM "${objectRefsTableName}" WHERE ${vaults.sql} AND "to_id"`, unique, { params: vaults.params })) {
    const referrer = { kind: String(row.from_kind), id: String(row.from_id) }
    referrers.set(`${referrer.kind}\u0000${referrer.id}`, referrer)
  }
  // DISTINCT and the order hold across the chunks (SQLite's text order is the code-point order).
  return [...referrers.values()].sort((left, right) => compareCodePoints(left.kind, right.kind) || compareCodePoints(left.id, right.id))
}

/** One link that blocks deleting `toId`. */
export type DeleteBlockingRef = { fromKind: string; fromId: string; toId: string }

/** The counted links to any of `ids` (the delete rule), sorted by (to, kind, from). Self links were never stored. */
export function queryDeleteBlockingRefs({ conn, scope }: ReadModelDb, ids: readonly string[]): DeleteBlockingRef[] {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return []
  const vaults = vaultScopeSql(scope)
  const rows = sqlInList(conn, `SELECT "from_kind", "from_id", "to_id" FROM "${objectRefsTableName}" WHERE ${vaults.sql} AND "counts" = 1 AND "to_id"`, unique, { params: vaults.params })
  return rows
    .map((row) => ({ fromKind: String(row.from_kind), fromId: String(row.from_id), toId: String(row.to_id) }))
    .sort((left, right) => compareCodePoints(left.toId, right.toId) || compareCodePoints(left.fromKind, right.fromKind) || compareCodePoints(left.fromId, right.fromId))
}
