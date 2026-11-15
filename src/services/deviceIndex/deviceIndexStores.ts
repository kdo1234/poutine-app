import { ensureObjectEmbeddingSchema } from '../readModel/embeddings'
import type { SqlConnection } from '../readModel/sqlConnection'
import { installUsageStoreSchema, usageStoreSchemaVersion } from '../sqliteIndex'
import { type DeviceIndexPlatform } from './platform'
import { embeddingsStoreFileName, usageFileName } from './protocol'
import { joinVaultPath, slashPath } from '../../domain/vaultPathIdentity'

/**
 * The device index owner's app-local stores beside its index file: model usage telemetry
 * (`usage-v<N>.sqlite`, `user_version` N) and the semantic-search vectors (`embeddings.sqlite`,
 * rows keyed by `vault_id`). Neither is derived from vault files (STORE-1). Usage is its own
 * versioned file (STORE-7), not the index schema; embeddings stay one file. Both survive an
 * index rebuild and are attached to every owner connection as `usage` and `embeddings`, so the
 * read-model queries that join them with the index (pending embedding targets, semantic search)
 * and the developer SQL console name their tables unqualified.
 */

const deviceIndexStoreFiles = {
  usage: usageFileName(usageStoreSchemaVersion),
  embeddings: embeddingsStoreFileName,
} as const

export type DeviceIndexStorePaths = { usage: string; embeddings: string }

export function deviceIndexStorePaths(folder: string): DeviceIndexStorePaths {
  const root = slashPath(folder)
  return { usage: joinVaultPath(root, deviceIndexStoreFiles.usage), embeddings: joinVaultPath(root, deviceIndexStoreFiles.embeddings) }
}

/** Creates the stores (WAL) and their tables if missing; the writer runs it once, before it attaches them. */
export function installDeviceIndexStores(platform: DeviceIndexPlatform, paths: DeviceIndexStorePaths) {
  const usage = platform.openConnection(paths.usage)
  try {
    if (!installUsageStoreSchema(usage)) throw new Error(`${paths.usage} holds another usage schema and is left unchanged.`)
  } finally {
    usage.close()
  }
  const embeddings = platform.openConnection(paths.embeddings)
  try {
    ensureObjectEmbeddingSchema(embeddings)
  } finally {
    embeddings.close()
  }
}

/** Attaches both stores to `conn` (a reader's read-only connection attaches them read-only). */
export function attachDeviceIndexStores(conn: SqlConnection, paths: DeviceIndexStorePaths) {
  conn.run('ATTACH DATABASE ? AS usage', [paths.usage])
  conn.run('ATTACH DATABASE ? AS embeddings', [paths.embeddings])
}
