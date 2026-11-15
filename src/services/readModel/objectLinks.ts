import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import { objectReferenceLinkLines } from '../../domain/objectReferenceLinks'
import { objectSchemas, type ObjectSchema } from '../../domain/objectSchemas'
import { objectRefsTableName, objectRefsToIdIndex } from './objectRefs'
import { sqlInList } from './sqlInList'

// Body and description links, stored on object_refs (body_line) with every
// other reference. There is no object_links table and no reader of an older
// one (STORE-6, STORE-7). Checkbox bodies stay `[links] bodyBacklinks`.
export type ObjectLinkRow = {
  fromKind: string
  fromId: string
  toId: string
  /** First markdown line of a body or description link; null for a field reference. */
  bodyLine: number | null
}

export type NoteBacklinkRow = {
  noteId: string
  title: string
  lineIndex: number
}

/** How many note backlinks one task panel reads (READ-1). */
const noteBacklinkLimit = 200

/** The checkbox body the device index reports (a kind with `[links] bodyBacklinks`). Not the backlink field. */
export function objectLinkSourceField(kind: string): string | undefined {
  const schema = (objectSchemas as Partial<Record<string, ObjectSchema>>)[kind]
  return schema?.bodyBacklinks ? schema.bodyField : undefined
}

/**
 * The markdown field whose links are backlinks (J11-1, D6): the kind's body
 * field, including one named code, or else its description when the kind has
 * no body field (a project).
 */
export function objectBacklinkField(kind: string): string | undefined {
  const schema = (objectSchemas as Partial<Record<string, ObjectSchema>>)[kind]
  if (!schema) return undefined
  if (schema.bodyField) return schema.bodyField
  return schema.fields.some((field) => field.key === 'description') ? 'description' : undefined
}

/** First line of each object id linked from the kind's backlink field. Self links are dropped. */
export function extractObjectBodyLinkLines(kind: string, record: Record<string, unknown>): Map<string, number> {
  const field = objectBacklinkField(kind)
  if (!field) return new Map()
  const body = record[field]
  if (typeof body !== 'string' || !body) return new Map()
  const fromId = typeof record.id === 'string' ? record.id : ''
  const lines = new Map<string, number>()
  for (const link of objectReferenceLinkLines(body)) {
    if (!link.id || link.id === fromId || lines.has(link.id)) continue
    lines.set(link.id, link.line)
  }
  return lines
}

export function extractObjectLinkTargets(kind: string, record: Record<string, unknown>): string[] {
  return [...extractObjectBodyLinkLines(kind, record).keys()]
}

/** Objects this id links, from object_refs, ordered by the target id. */
export function queryObjectLinksFrom(db: ReadModelDb, fromId: string): ObjectLinkRow[] {
  return queryObjectLinks(db, '"from_id"', '"to_id"', fromId)
}

/** Objects that link this id, from object_refs, ordered by the source id. */
export function queryObjectLinksTo(db: ReadModelDb, toId: string): ObjectLinkRow[] {
  return queryObjectLinks(db, '"to_id"', '"from_id"', toId)
}

function queryObjectLinks({ conn, scope }: ReadModelDb, column: string, orderColumn: string, value: string): ObjectLinkRow[] {
  if (!value) return []
  const vaults = vaultScopeSql(scope)
  // A link-to read seeks (vault_id, to_id). Ordering by from_id would otherwise walk the primary key for the whole vault (READ-1).
  const indexedBy = column === '"to_id"' ? ` INDEXED BY "${objectRefsToIdIndex}"` : ''
  return conn.all(`SELECT "from_kind", "from_id", "to_id", "body_line" FROM "${objectRefsTableName}"${indexedBy} WHERE ${vaults.sql} AND ${column} = ? ORDER BY ${orderColumn}, "vault_id"`, [...vaults.params, value]).map((row) => ({
    fromKind: String(row.from_kind ?? ''),
    fromId: String(row.from_id ?? ''),
    toId: String(row.to_id ?? ''),
    bodyLine: row.body_line === null || row.body_line === undefined ? null : Number(row.body_line),
  }))
}

/** Notes whose body links `toId`, with the stored title and the first line (READ-1: the to_id index, then those ids). */
export function queryNoteBacklinks({ conn, scope }: ReadModelDb, toId: string): NoteBacklinkRow[] {
  if (!toId) return []
  const vaults = vaultScopeSql(scope, 'r')
  const links = conn.all(
    `SELECT r."from_id" AS "from_id", r."body_line" AS "body_line" FROM "${objectRefsTableName}" r INDEXED BY "${objectRefsToIdIndex}" WHERE ${vaults.sql} AND r."to_id" = ? AND r."from_kind" = 'note' AND r."body_line" IS NOT NULL ORDER BY r."from_id", r."vault_id" LIMIT ${noteBacklinkLimit}`,
    [...vaults.params, toId],
  )
  const ids = links.map((row) => String(row.from_id ?? '')).filter(Boolean)
  if (!ids.length) return []
  const titleVaults = vaultScopeSql(scope)
  const titles = new Map<string, string>()
  // Owner table `note` (ownerTableName), not the schema's `notes`. The stored title, never the body.
  for (const row of sqlInList(conn, `SELECT "id", "title" FROM "note" WHERE ${titleVaults.sql} AND "id"`, ids, { params: titleVaults.params, suffix: ` LIMIT ${noteBacklinkLimit}` })) {
    titles.set(String(row.id ?? ''), String(row.title ?? ''))
  }
  return links.map((row) => {
    const noteId = String(row.from_id ?? '')
    const title = (titles.get(noteId) ?? '').trim()
    return { noteId, title: title || noteId, lineIndex: Number(row.body_line) }
  })
}
