import { extractFileLinks } from '../../domain/fileLinks'
import { pathParentDir } from '../../domain/vaultPathIdentity'
import { pathCompareKey } from '../../domain/textFold'
import { markdownFieldsOf } from '../../domain/markdownFields'
import { vaultScopeSql, type ReadModelDb, type VaultWriteDb } from './vaultScope'
import { sqlInList } from './sqlInList'
import { compareCodePoints } from '../../domain/compareCodePoints'

// Path-link index: file_links (vault_id, from_id, field, to_path) holds, per object and
// markdown field, every vault file the text links (docs/design/path-link-index.md). `to_path`
// is the case-folded key (NFC + toLowerCase), so a link differing only in case finds the same
// row. The table holds paths only, never text: files stay authoritative and the table is
// derived and disposable (STORE-1, STORE-7). Re-clip cleanup asks it whether a file is linked.

export const fileLinksTableName = 'file_links'
/** The (vault, to_path) index: "who links this file" is a seek on it. */
const fileLinksToPathIndex = `idx_${fileLinksTableName}_to_path`

export function fileLinksSchemaSql(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS "${fileLinksTableName}" ("vault_id" TEXT NOT NULL, "from_kind" TEXT NOT NULL, "from_id" TEXT NOT NULL, "field" TEXT NOT NULL, "to_path" TEXT NOT NULL, "n" INTEGER NOT NULL, "is_image" INTEGER NOT NULL, PRIMARY KEY ("vault_id", "from_id", "field", "to_path"));`,
    `CREATE INDEX IF NOT EXISTS "${fileLinksToPathIndex}" ON "${fileLinksTableName}" ("vault_id", "to_path");`,
  ]
}

/** Replaces the file links of the `kind` object `record` (file at vault-relative `path`): its rows are deleted, the extracted ones inserted. */
export function upsertFileLinkRows({ conn, vaultId }: VaultWriteDb, kind: string, record: Record<string, unknown>, path: string) {
  const id = typeof record.id === 'string' ? record.id : ''
  if (!id) return
  conn.run(`DELETE FROM "${fileLinksTableName}" WHERE "vault_id" = ? AND "from_id" = ?`, [vaultId, id])
  const folder = pathParentDir(path)
  for (const field of markdownFieldsOf(kind)) {
    const text = record[field]
    if (typeof text !== 'string' || text === '') continue
    const rows = new Map<string, { n: number; image: number }>()
    for (const link of extractFileLinks(text, folder)) {
      const row = rows.get(link.key) ?? { n: 0, image: 0 }
      row.n += 1
      if (link.form === 'image') row.image = 1
      rows.set(link.key, row)
    }
    for (const [toPath, row] of rows) {
      conn.run(`INSERT OR IGNORE INTO "${fileLinksTableName}" ("vault_id", "from_kind", "from_id", "field", "to_path", "n", "is_image") VALUES (?, ?, ?, ?, ?, ?, ?)`, [vaultId, kind, id, field, toPath, row.n, row.image])
    }
  }
}

export function deleteFileLinkRows({ conn, vaultId }: VaultWriteDb, id: string) {
  if (!id) return
  conn.run(`DELETE FROM "${fileLinksTableName}" WHERE "vault_id" = ? AND "from_id" = ?`, [vaultId, id])
}

export type FileLinker = { kind: string; id: string; field: string; toPath: string; n: number; isImage: boolean }

/** The rows linking any of the vault-relative `paths` (compared by their case-folded key), sorted by (path, kind, id, field). */
export function queryFileLinkers({ conn, scope }: ReadModelDb, paths: readonly string[]): FileLinker[] {
  const keys = [...new Set(paths.filter(Boolean).map(pathCompareKey))]
  if (keys.length === 0) return []
  const vaults = vaultScopeSql(scope)
  const rows = sqlInList(conn, `SELECT "from_kind", "from_id", "field", "to_path", "n", "is_image" FROM "${fileLinksTableName}" WHERE ${vaults.sql} AND "to_path"`, keys, { params: vaults.params })
  return rows
    .map((row) => ({ kind: String(row.from_kind), id: String(row.from_id), field: String(row.field), toPath: String(row.to_path), n: Number(row.n), isImage: Number(row.is_image) === 1 }))
    .sort((a, b) => compareCodePoints(a.toPath, b.toPath) || compareCodePoints(a.kind, b.kind) || compareCodePoints(a.id, b.id) || compareCodePoints(a.field, b.field))
}
