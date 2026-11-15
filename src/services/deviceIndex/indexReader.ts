import { indexedVaultRoots, inReadSnapshot } from '../readModel/deviceIndexState'
import type { SqlConnection } from '../readModel/sqlConnection'
import { readModelDb, vaultScopeIds } from '../readModel/vaultScope'
import { isReadModelOpName, runReadModelOp } from '../readModel/client/ops'
import { attachDeviceIndexStores, deviceIndexStorePaths } from './deviceIndexStores'
import { indexPathFolder, type DeviceIndexPlatform, type VaultFileSource } from './platform'
import { indexReadFailure } from '../readModel/client/indexWireProtocol'
import { packIndexValue, type IndexReadOutcome, type IndexScope } from './protocol'

/**
 * Read execution on the device index's reader threads (the desktop service's reader threads,
 * the iOS owner's reader pool): `executeReadOp(op, args, scope)`, one read-model OPERATION per
 * call (a list page and its hydration, a global search, a lookup), run in one read snapshot on
 * the reader's own connection, its answer packed for the wire.
 *
 * The operations are the read-model client's registry (`src/services/readModel/client/ops.ts`,
 * READ-7): the single definition of every read, run here exactly as a window names it. The
 * owner's index is always persisted (no stale schema to report).
 */

export type IndexReader = {
  executeReadOp(op: string, args: unknown, scope: IndexScope): IndexReadOutcome
  /** The vaults the file holds and the root each is indexed from (an older file's, for the versioned rebuild). */
  vaults(): Array<{ vaultId: string; root: string }>
  close(): void
}

/**
 * A reader over its own read-only connection to the index file at `path`, with the owner's
 * app-local stores beside it attached read-only (embeddings for semantic search, usage for the
 * SQL console), once the writer has created them.
 */
export function openIndexReader(platform: DeviceIndexPlatform, path: string): IndexReader {
  const conn = platform.openConnection(path, { readOnly: true })
  const stores = deviceIndexStorePaths(indexPathFolder(path))
  if (platform.fileExists(stores.usage) && platform.fileExists(stores.embeddings)) attachDeviceIndexStores(conn, stores)
  return indexReaderOver(conn, platform.files)
}

/** A reader over `conn`; with the owner's vault `files` it also answers object-file validation (PF9). */
function indexReaderOver(conn: SqlConnection, files?: VaultFileSource): IndexReader {
  const owner = { schemaStale: false, ...(files ? { files } : {}) }
  return {
    executeReadOp(op, args, scope) {
      if (!isReadModelOpName(op)) return indexReadFailure('unknown-op')
      if (vaultScopeIds(scope).length === 0) return indexReadFailure('scope')
      try {
        const value = inReadSnapshot(conn, () => runReadModelOp(op, readModelDb(conn, scope), (args ?? {}) as never, owner))
        return { ok: true, value: packIndexValue(value) }
      } catch {
        return indexReadFailure('read-failed')
      }
    },
    vaults() {
      return indexedVaultRoots(conn)
    },
    close() {
      conn.close()
    },
  }
}
