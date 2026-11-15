import type { VaultIndexChange, VaultIndexReadError } from './vaultIndexFiles'

/**
 * Messages of the device index (READ-6), the same on both owners: the desktop service
 * (`electron/indexService/`: Electron main ↔ the service's utility process, a window ↔ the
 * service over one MessagePort per window, the service ↔ its worker threads) and the iOS owner
 * (`DeviceIndexOwner`: a web view ↔ the owner over the `poutine-index:` scheme, the owner ↔ the
 * JavaScriptCore contexts of its writer and reader threads).
 * Plain data only (structured clone). One message per read-model OPERATION, never one per
 * SQL statement.
 */

// ─── A window's side (the read-model client's transports) ───

export type {
  DeviceIndexStoreCommand as IndexStoreCommand,
  IndexChangedEvent,
  IndexChangedObject,
  IndexFieldTransition,
  IndexPortMessage,
  IndexPortRequest,
  
  
  IndexReadOutcome,
  IndexScope,
  IndexWriteSource,
} from '../readModel/client/indexWireProtocol'
import type { DeviceIndexStoreCommand as IndexStoreCommand, IndexChangedEvent, IndexChangedObject, IndexFieldTransition, IndexReadReason, IndexScope, IndexWriteSource } from '../readModel/client/indexWireProtocol'

// ─── Electron main ↔ the service ───

/** The first message main sends the forked service: where the index files live. */
export type IndexServiceStart = { type: 'start'; folder: string; readerCount?: number; walFrameLimit?: number; readBudgetMs?: number }

/** Embeddings stay one app-local file beside the index (not derived from vault files). Usage is `usageFileName`. */
export const embeddingsStoreFileName = 'embeddings.sqlite'

export type IndexServiceCommand =
  | { type: 'open-vault'; requestId: number; vaultId: string; root: string }
  | { type: 'apply'; requestId?: number; vaultId: string; root: string; changes: VaultIndexChange[]; head?: string | null; source: IndexWriteSource; covered?: string[] }
  | { type: 'rebuild'; requestId?: number; vaultId: string; root: string; head: string | null }
  | { type: 'committed'; requestId?: number; vaultId: string; root: string; from: string; head: string; changes: VaultIndexChange[]; pending: string[] }
  | { type: 'skip-vault'; vaultId: string }
  /** The device no longer knows the vault at `root`: its rows go (`IndexWriter.forgetVaultRoot`). */
  | { type: 'forget-vault'; requestId: number; root: string }
  /** A window's port, bound to the vaults it has mounted (SEC-1): it may read only those. */
  | { type: 'connect'; portId: string; vaultIds: readonly string[] }
  /** The vaults a window's port may read now (it mounted or unmounted one). */
  | { type: 'port-vaults'; requestId?: number; portId: string; vaultIds: readonly string[] }
  | { type: 'disconnect'; portId: string }
  | { type: 'stats'; requestId: number }
  | { type: 'checkpoint'; requestId: number }
  | { type: 'shutdown'; requestId: number }

/**
 * `vault-root-conflict`: the file already holds `vaultId` indexed from another folder that
 * still carries that id — the requested folder is a copy (the app's copied-vault flow,
 * `CopiedVaultError` → `giveVaultNewIdentity`).
 * `retired`: ids that answer no read any more (their rows deleted, or moved to `vaultId`).
 * `rekeyed`: `vaultId` took over the rows of `from` (the same folder, stamped with its durable
 * id): built when `from` was, at `from`'s index version and recorded commit.
 */
export type OpenVaultResult =
  | { ok: true; vaultId: string; root: string; indexedCommit: string | null; moved?: { from: string }; rekeyed?: { from: string; indexVersion: number }; retired?: string[] }
  | { ok: false; code: 'vault-root-conflict'; vaultId: string; root: string; existingRoot: string; message: string }

export type IndexWriteResult = {
  vaultId: string
  source: IndexWriteSource
  indexVersion: number
  changed: IndexChangedObject[]
  transitions: IndexFieldTransition[]
  /** Files read (objects and chats) and paths deleted in this batch. */
  read: number
  deleted: number
  errors: VaultIndexReadError[]
  /** WAL frames after the batch (a PASSIVE checkpoint's `log`). */
  walFrames: number
  /** The commit the vault is indexed up to after the batch, if any. */
  indexedCommit: string | null
}

/** A vault the file holds: its root, and whether its first build finished (reads are served). */
export type IndexedVault = { vaultId: string; root: string; built: boolean }

export type IndexServiceStats = {
  file: string
  readFile: string
  vaults: IndexedVault[]
  pendingVaults: string[]
  reads: number
  readsCancelled: number
  checkpoints: number
  checkpointsBusy: number
  maxWalFrames: number
  lastWalFrames: number
  heldReadsMax: number
  writeBatches: number
  /** Per vault: objects and chats written or deleted (test mode's indexing counter). */
  indexedByVault: Record<string, number>
  /** Per vault and vault-relative path: how many batches indexed it. */
  indexedPaths: Record<string, Record<string, number>>
  /** Per vault and path: how many of those batches were a queue commit re-reading it (STORE-11). */
  commitReadPaths: Record<string, Record<string, number>>
  broadcasts: number
  /** Full rebuilds of a vault (its first build, an unknown recorded commit, the explicit rebuild). */
  rebuilds: number
  /** Per vault id: reads answered `unavailable` because the vault is not readable (READ-5). */
  unavailableReads: Record<string, number>
  ports: number
}

export type IndexServiceEvent =
  | { type: 'ready'; file: string; readFile: string; pendingVaults: Array<{ vaultId: string; root: string }> }
  | { type: 'reply'; requestId: number; ok: true; value: unknown }
  | { type: 'reply'; requestId: number; ok: false; reason: IndexReadReason }
  | ({ type: 'changed' } & IndexChangedEvent)
  | { type: 'switched'; file: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; event: string; details?: Record<string, unknown> }

// ─── The service ↔ its worker threads ───

export type ReaderWorkerRequest =
  | { type: 'open'; jobId: number; path: string }
  | { type: 'read'; jobId: number; op: string; args: unknown; scope: IndexScope }
  | { type: 'close'; jobId: number }
  /** The vaults the open file holds (an older index file's, for the versioned rebuild). */
  | { type: 'vaults'; jobId: number }

export type WriterCommand =
  | { type: 'open'; path: string; walFrameLimit?: number }
  | { type: 'open-vault'; vaultId: string; root: string }
  | { type: 'forget-vault'; root: string }
  | { type: 'apply'; vaultId: string; root: string; changes: VaultIndexChange[]; head?: string | null; source: IndexWriteSource; covered?: string[] }
  | { type: 'rebuild'; vaultId: string; root: string; head: string | null }
  | { type: 'committed'; vaultId: string; root: string; from: string; head: string; changes: VaultIndexChange[]; pending: string[] }
  | { type: 'store'; command: IndexStoreCommand }
  | { type: 'checkpoint'; mode: 'PASSIVE' | 'RESTART' | 'TRUNCATE' }
  | { type: 'vaults' }
  | { type: 'stats' }
  | { type: 'close' }

export type WriterWorkerRequest = { jobId: number; command: WriterCommand }

export type WorkerReply = { jobId: number; ok: true; value: unknown } | { jobId: number; ok: false; reason: IndexReadReason }

// ─── Compact payloads (shared with the window's transport) ───

export { packIndexValue, unpackIndexValue } from '../readModel/client/wireValues'

/** The index file of schema `version` in the service's folder (userData): `index-v<N>.sqlite`. */
export function indexFileName(version: number) {
  return `index-v${version}.sqlite`
}

/** The usage store of schema `version` beside the index file: `usage-v<N>.sqlite`. */
export function usageFileName(version: number) {
  return `usage-v${version}.sqlite`
}

/** The schema version of an index file name, or null for any other file. */
export function indexFileVersion(name: string): number | null {
  const match = /^index-v(\d+)\.sqlite$/u.exec(name)
  return match ? Number(match[1]) : null
}
