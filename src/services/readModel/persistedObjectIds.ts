import { deriveKindSchema, readModelSourceForKind } from './schema'
import { sqlIdentifier } from './sqlConnection'
import { readModelKindConfigs } from './config'
import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ReadModelListKind } from './types'
import { logRuntimeError } from '../logger'

/** Every indexed vault-object id in the read's vaults (per-kind reads swallow errors). */
function persistedObjectIdsFromDb(db: ReadModelDb): string[] {
  const ids: string[] = []
  for (const config of readModelKindConfigs) {
    if (readModelSourceForKind(config.kind) !== 'vault-object') continue
    try {
      ids.push(...readModelIdsForKindFromDb(db, config.kind))
    } catch {
      // best-effort: missing or stale derived tables are reported through the index status path
    }
  }
  return ids
}

/**
 * The persisted ids, or null when the index cannot be read at all (a closed or broken
 * database). The per-kind reads swallow errors, so an unreadable index would otherwise
 * look like an EMPTY vault: every restored record would be treated as new, and its first
 * autosave would write a blank record over the file on disk.
 */
export function readablePersistedObjectIdsFromDb(db: ReadModelDb): string[] | null {
  try {
    db.conn.get('select count(*) as "count" from sqlite_master')
  } catch (error) {
    logRuntimeError('index.persisted_ids_probe_failed', error)
    return null
  }
  return persistedObjectIdsFromDb(db)
}

/** Ids of one kind in the read's vaults, ordered case-insensitively; throws when the table cannot be read, so a broken index is not mistaken for an empty one. */
export function readModelIdsForKindFromDb(db: ReadModelDb, kind: ReadModelListKind): string[] {
  const ids: string[] = []
  const schema = deriveKindSchema(kind)
  const vaults = vaultScopeSql(db.scope)
  for (const row of db.conn.all(`select id from ${sqlIdentifier(schema.tableName)} where ${vaults.sql} order by id collate nocase asc`, vaults.params)) {
    const id = row.id
    if (typeof id === 'string' && id) ids.push(id)
  }
  return ids
}
