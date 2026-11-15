import { vaultIdForPath } from '../domain/vaultPathIdentity'
import type { SessionDocument, WorkspaceObject } from '../domain/types'
import type { VaultChatMetadata } from '../services/chatVault'
import { openNodeSqliteConnection } from '../services/readModel/nodeSqliteConnection'
import type { SqlConnection } from '../services/readModel/sqlConnection'
import type { ReadModelChange } from '../services/readModel/client/types'
import { openPoutineIndex, type IndexLogEntry, type PoutineIndex, type SqliteIndexOptions } from '../services/sqliteIndex'

/**
 * Test indexes on node:sqlite, the device index owners' engine (READ-6): the same schema,
 * indexer and read-model SQL the desktop service and the iOS owner run, over an in-memory
 * database (or `path`). Every write is announced on a test bus (`onTestIndexWrite`) with the
 * kinds and ids its logs name, so the in-process read-model transport (inProcessReadModelTransport.ts)
 * can tell its client what changed, as the owners' change broadcasts do.
 */

export type TestIndexWrite = { db: SqlConnection; changed: readonly ReadModelChange[] }

const listeners = new Set<(write: TestIndexWrite) => void>()

export function onTestIndexWrite(listener: (write: TestIndexWrite) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function announceTestIndexWrite(db: SqlConnection, changed: readonly ReadModelChange[]) {
  if (changed.length === 0) return
  for (const listener of [...listeners]) listener({ db, changed })
}

/** The row changes an index write's logs record (insert/update/delete with a kind), deduplicated. */
function changesFromIndexLogs(logs: readonly IndexLogEntry[]): ReadModelChange[] {
  const seen = new Set<string>()
  const changes: ReadModelChange[] = []
  for (const log of logs) {
    if (log.action !== 'insert' && log.action !== 'update' && log.action !== 'delete') continue
    if (typeof log.kind !== 'string' || !log.kind) continue
    const id = typeof log.id === 'string' && log.id ? log.id : undefined
    const key = `${log.kind}\u0000${id ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    changes.push(id ? { kind: log.kind, id } : { kind: log.kind })
  }
  return changes
}

/** `index` with every write announced on the test bus. */
function announcingIndex(index: PoutineIndex): PoutineIndex {
  const announce = (logs: IndexLogEntry[]) => {
    announceTestIndexWrite(index.db, changesFromIndexLogs(logs))
    return logs
  }
  return {
    ...index,
    indexWorkspace: (...args) => announce(index.indexWorkspace(...args)),
    indexWorkspaceDelta: (delta) => announce(index.indexWorkspaceDelta(delta)),
    startRebuild(root) {
      const rebuild = index.startRebuild(root)
      return {
        add: (objects, chats) => rebuild.add(objects, chats),
        finish: (options) => announce(rebuild.finish(options)),
        get read() { return rebuild.read },
      }
    },
    upsertObjectEmbeddings(model, rows) {
      index.upsertObjectEmbeddings(model, rows)
      if (rows.length > 0) announceTestIndexWrite(index.db, [{ kind: 'embedding' }])
    },
    pruneStaleObjectEmbeddings() {
      const pruned = index.pruneStaleObjectEmbeddings()
      if (pruned > 0) announceTestIndexWrite(index.db, [{ kind: 'embedding' }])
      return pruned
    },
    clearObjectEmbeddings() {
      index.clearObjectEmbeddings()
      announceTestIndexWrite(index.db, [{ kind: 'embedding' }])
    },
  }
}

/** A test index over `conn` (default: a new in-memory node:sqlite database). */
export function openTestIndex(conn: SqlConnection = openNodeSqliteConnection(':memory:'), options: SqliteIndexOptions = {}): PoutineIndex {
  return announcingIndex(openPoutineIndex(conn, options))
}

/** A new empty test index (async, like the owners' opens). Test indexes hold no persisted bytes. */
export async function createSqliteIndex(_bytes?: null, _origin?: string, options: SqliteIndexOptions = {}): Promise<PoutineIndex> {
  return openTestIndex(openNodeSqliteConnection(':memory:'), options)
}

export type TestWorkspaceIndexOptions = { complete?: boolean; vaultId?: string }

/**
 * A test index built from `objects` and `chats` as a full rebuild of the vault at `root`
 * builds it (`complete: false`: upserts only, deletes nothing).
 */
export async function createWorkspaceIndex(
  root: string,
  _sessions: SessionDocument[],
  chats: VaultChatMetadata[] = [],
  objects: WorkspaceObject[] = [],
  _existingBytes?: null,
  _onProgress?: unknown,
  options: TestWorkspaceIndexOptions = {},
): Promise<{ index: PoutineIndex; logs: IndexLogEntry[] }> {
  const index = openTestIndex(openNodeSqliteConnection(':memory:'), { vaultId: options.vaultId, defaultVaultId: vaultIdForPath(root) })
  const rebuild = index.startRebuild(root)
  rebuild.add(objects, chats)
  const logs = rebuild.finish({ pruneMissing: options.complete !== false })
  return { index, logs }
}
