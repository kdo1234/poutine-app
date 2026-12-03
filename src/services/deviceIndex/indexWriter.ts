import type { UsageRecord, WorkspaceObject } from '../../domain/types'
import { objectReferenceUrlPrefix } from '../../domain/objectReferenceLinks'
import { objectKindForId } from '../../domain/objectKindConfig'
import { bumpVaultIndexVersion, forgetIndexedVault, indexedVaultRoot, indexedVaultRoots, indexedVaultStates, markVaultBuilt, rekeyIndexedVault, setIndexedVaultRoot, vaultHoldsRows, vaultIndexVersion, walCheckpoint, type WalCheckpointMode } from '../readModel/deviceIndexState'
import { objectLinkSourceField } from '../readModel/objectLinks'
import { queryObjectColumnValues } from '../readModel/objectLookups'
import { deriveKindSchema } from '../readModel/schema'
import type { SqlConnection } from '../readModel/sqlConnection'
import type { ReadModelListKind } from '../readModel/types'
import { readModelDb } from '../readModel/vaultScope'
import { indexedVaultCommit, insertUsageRecord, installPoutineIndexSchema, openPoutineIndex, recordIndexedVaultCommit, workspaceIndexSchemaVersion, type IndexLogEntry, type IndexRebuild, type PoutineIndex } from '../sqliteIndex'
import { vaultIdFromSettingsYaml, vaultSettingsKeyFor } from '../vaultSettings'
import { attachDeviceIndexStores, deviceIndexStorePaths, installDeviceIndexStores } from './deviceIndexStores'
import { indexPathFolder, type DeviceIndexPlatform } from './platform'
import type { IndexChangedObject, IndexedVault, IndexFieldTransition, IndexStoreCommand, IndexWriteResult, IndexWriteSource, OpenVaultResult } from './protocol'
import { loadVaultIndexData, loadVaultIndexPaths, type VaultIndexChange, type VaultIndexData } from './vaultIndexFiles'
import type { VaultIndexReadError } from './vaultIndexFiles'
import { sqlInListChunks } from '../readModel/sqlInList'
import { pushToMapList } from '../../domain/mapList'
import { canonicalVaultRoot } from '../../domain/vaultEventRouting'
import { joinVaultPath, slashPath } from '../../domain/vaultPathIdentity'
import { logRuntimeError } from '../logger'
import { trimTrailingSlashes } from '../../domain/trailingTrim'

/** Changes per sub-batch of one apply (PF3). */
const applySubBatchSize = 5000

/**
 * The fields whose before/after values a batch reports (`IndexWriteResult.transitions`): a
 * window reacts to a task status it did not change (projecting it into closed notes,
 * src/app/noteCheckboxProjection.ts) and to a note body whose linked checkboxes were ticked
 * anywhere — in the editor, in another app, by a sync merge or an agent (TIN1) — without
 * reading the index before the batch lands.
 */
type ReportedField = { field: string; reported?: (before: string, after: string) => boolean }

/** A note body is reported only when one side links a task: no other body can hold a linked checkbox. */
const taskLinkMarker = `${objectReferenceUrlPrefix}task_`
const linksATask = (before: string, after: string) => before.includes(taskLinkMarker) || after.includes(taskLinkMarker)

const reportedTransitionFields: Partial<Record<ReadModelListKind, readonly ReportedField[]>> = { task: [{ field: 'status' }] }

/** The kind's reported fields, plus the body whose links feed the backlink index (a note's) when it is a read-model column. */
function fieldsReportedFor(kind: ReadModelListKind): readonly ReportedField[] {
  const body = objectLinkSourceField(kind)
  const linkedBody = body && deriveKindSchema(kind).columns.some((column) => column.name === body) ? [{ field: body, reported: linksATask }] : []
  return [...reportedTransitionFields[kind] ?? [], ...linkedBody]
}

/**
 * The device index's one writer (the desktop index service's writer thread, the iOS owner's
 * writer thread: the same TypeScript, over the platform's connection and file reads,
 * `platform.ts`). It owns the write connection of the versioned index file: the schema is
 * installed once when the file opens
 * (never DDL per write: that would invalidate every reader's prepared statements), and each
 * batch — a queue write's paths, a sync's `changedPaths`, a vault-open catch-up, a rebuild —
 * is one transaction (each object a savepoint inside it) that also records the commit it
 * brings the vault up to and bumps the vault's index version. It reads the vault files
 * itself (`vaultIndexFiles.ts`, STORE-2): no window is involved. A rebuild may commit in
 * chunks (`rebuildChunkSize`: iOS runs the TypeScript in an interpreter-only JavaScriptCore,
 * so it holds the write transaction for ~50 objects at a time, not the whole vault).
 *
 * Automatic checkpoints are off: after each batch it runs a PASSIVE checkpoint and reports
 * the WAL's frame count; the dispatcher decides when to drain the readers for a TRUNCATE.
 */

/** Objects per rebuild transaction on the desktop (PF12): one transaction for a whole vault grew the
 *  WAL to the size of the index. */
export const desktopRebuildChunkSize = 2_000

export type IndexWriterOptions = {
  /** Whether the folder at `root` still carries `vaultId` (default: it exists and its settings name that vault). */
  rootCarriesVault?: (root: string, vaultId: string) => boolean
  /** Objects per transaction of a rebuild (default: the whole vault in one transaction). */
  rebuildChunkSize?: number
}

export type IndexWriterStats = {
  writeBatches: number
  indexedByVault: Record<string, number>
  indexedPaths: Record<string, Record<string, number>>
  /** Per vault and path: how many of those batches were a queue commit's re-read (recordCommit). */
  commitReadPaths: Record<string, Record<string, number>>
}

type Batch = { changed: IndexChangedObject[]; indexVersion: number; transitions: IndexFieldTransition[] }

/** The key the vault at `root` is indexed under (`vaultSettingsKeyFor`: its stamped id, else its path id). */
export function vaultKeyForRootFrom(platform: DeviceIndexPlatform, root: string): string {
  const read = platform.files.read(joinVaultPath(slashPath(root), 'settings/settings.yaml'), root)
  return vaultSettingsKeyFor({ vaultId: 'text' in read ? vaultIdFromSettingsYaml(read.text) : undefined }, root)
}

function defaultRootCarriesVault(platform: DeviceIndexPlatform) {
  return (root: string, vaultId: string) => platform.files.isDirectory(root) && vaultKeyForRootFrom(platform, root) === vaultId
}

/** One folder, whatever spelling the caller used (`C:\Vault` and `C:/Vault`, PORT-1). */
function oneIndexFolder(left: string, right: string) {
  const canonical = canonicalVaultRoot(left)
  return canonical !== '' && canonical === canonicalVaultRoot(right)
}

function changedObjects(logs: readonly IndexLogEntry[]): IndexChangedObject[] {
  const seen = new Set<string>()
  const changed: IndexChangedObject[] = []
  for (const log of logs) {
    if ((log.action !== 'insert' && log.action !== 'update' && log.action !== 'delete') || !log.kind || !log.id) continue
    const key = `${log.kind}\u0000${log.id}`
    if (seen.has(key)) continue
    seen.add(key)
    changed.push({ kind: log.kind, id: log.id })
  }
  return changed
}

type WatchedFields = { kind: ReadModelListKind; ids: string[]; fields: readonly ReportedField[] }

function watchedFields(objects: readonly WorkspaceObject[]): WatchedFields[] {
  const byKind = new Map<ReadModelListKind, string[]>()
  for (const object of objects) {
    const kind = objectKindForId(object.id) as ReadModelListKind | null
    if (!kind || fieldsReportedFor(kind).length === 0) continue
    pushToMapList(byKind, kind, object.id)
  }
  return [...byKind].map(([kind, ids]) => ({ kind, ids, fields: fieldsReportedFor(kind) }))
}

export class IndexWriter {
  private readonly indexes = new Map<string, PoutineIndex>()
  private readonly rootCarriesVault: (root: string, vaultId: string) => boolean
  private readonly rebuildChunkSize: number | undefined
  readonly stats: IndexWriterStats = { writeBatches: 0, indexedByVault: {}, indexedPaths: {}, commitReadPaths: {} }
  /**
   * Per vault: the vault-relative paths a batch read (with no read error) since the vault's
   * recorded commit last advanced. A queue commit's paths among them are not read again
   * (`recordCommit`); every other path the commit changed is. In memory: a new writer starts
   * empty, and reads more, never fewer.
   */
  private readonly readSinceCommit = new Map<string, Set<string>>()

  readonly path: string
  private readonly conn: SqlConnection
  private readonly platform: DeviceIndexPlatform

  private constructor(platform: DeviceIndexPlatform, path: string, conn: SqlConnection, options: IndexWriterOptions) {
    this.platform = platform
    this.path = path
    this.conn = conn
    this.rootCarriesVault = options.rootCarriesVault ?? defaultRootCarriesVault(platform)
    this.rebuildChunkSize = options.rebuildChunkSize
  }

  /**
   * Opens (creating it if new) the index file at `path` and installs its schema once.
   * Refuses a file of another schema version: such a file is never migrated or replaced in
   * place (STORE-7); the service builds the current version's own file beside it.
   */
  static open(platform: DeviceIndexPlatform, path: string, options: IndexWriterOptions = {}): IndexWriter {
    const stores = deviceIndexStorePaths(indexPathFolder(path))
    installDeviceIndexStores(platform, stores)
    const conn = platform.openConnection(path, { autoCheckpoint: false })
    if (!installPoutineIndexSchema(conn)) {
      conn.close()
      throw new Error(`${path} holds another index schema version than ${workspaceIndexSchemaVersion}.`)
    }
    attachDeviceIndexStores(conn, stores)
    return new IndexWriter(platform, path, conn, options)
  }

  private indexFor(vaultId: string) {
    let index = this.indexes.get(vaultId)
    if (!index) {
      index = openPoutineIndex(this.conn, { vaultId, schemaInstalled: true })
      this.indexes.set(vaultId, index)
    }
    return index
  }

  /**
   * Opens `vaultId` from `root`. A vault is indexed from one folder: a new vault is recorded;
   * the same folder again is fine; another folder is refused while the recorded one still
   * carries the id (the new one is a copy), and taken over when the recorded one is gone or
   * is another vault now (the vault moved; its rows hold vault-relative paths, so none change).
   * A new id whose folder the file already holds under an id the folder no longer carries (an
   * unstamped vault given its durable id) takes that id's rows over (`rekeyed`): the same
   * folder's files, so the next catch-up diffs from the recorded commit instead of rebuilding.
   */
  openVault(vaultId: string, root: string): OpenVaultResult {
    const target = { conn: this.conn, vaultId }
    const existingRoot = indexedVaultRoot({ conn: this.conn, scope: vaultId })
    // The recorded spelling wins: a second spelling of the same folder is not a copy and not a move.
    const recorded = existingRoot !== null && oneIndexFolder(existingRoot, root) ? existingRoot : null
    if (existingRoot === null || recorded !== null) {
      const rekeyed = existingRoot === null ? this.rekeySupersededVault(vaultId, root) : null
      if (existingRoot === null && !rekeyed) setIndexedVaultRoot(target, root)
      const retired = [...(rekeyed ? [rekeyed.from] : []), ...this.retireSupersededVaults(vaultId, root)]
      return { ok: true, vaultId, root: recorded ?? root, indexedCommit: indexedVaultCommit(this.indexFor(vaultId)), ...(rekeyed ? { rekeyed } : {}), ...(retired.length > 0 ? { retired } : {}) }
    }
    if (this.rootCarriesVault(existingRoot, vaultId)) {
      return {
        ok: false,
        code: 'vault-root-conflict',
        vaultId,
        root,
        existingRoot,
        message: `The index already holds vault ${vaultId} from ${existingRoot}, which still carries that vault id: ${root} is a copy and needs its own identity.`,
      }
    }
    setIndexedVaultRoot(target, root)
    const retired = this.retireSupersededVaults(vaultId, root)
    return { ok: true, vaultId, root, indexedCommit: indexedVaultCommit(this.indexFor(vaultId)), moved: { from: existingRoot }, ...(retired.length > 0 ? { retired } : {}) }
  }

  /** Other vault ids indexed from `root` whose folder now carries `vaultId` instead. */
  private supersededVaults(vaultId: string, root: string): string[] {
    return indexedVaultRoots(this.conn)
      .filter((other) => other.vaultId !== vaultId && oneIndexFolder(other.root, root) && !this.rootCarriesVault(root, other.vaultId))
      .map((other) => other.vaultId)
  }

  /**
   * When `vaultId` holds no rows and its folder was indexed under an id it no longer carries,
   * moves that id's rows to `vaultId` in one transaction (a built one first, when several):
   * its recorded commit, index version and built state come along. Null when there is none,
   * or `vaultId` already holds rows (then the superseded ids are retired as usual).
   */
  private rekeySupersededVault(vaultId: string, root: string): { from: string; indexVersion: number } | null {
    const superseded = this.supersededVaults(vaultId, root)
    if (superseded.length === 0 || vaultHoldsRows(this.conn, vaultId)) return null
    const built = new Set(indexedVaultStates(this.conn).filter((vault) => vault.built).map((vault) => vault.vaultId))
    const from = superseded.find((id) => built.has(id)) ?? superseded[0]
    if (from === undefined) return null
    try {
      this.conn.transaction(() => rekeyIndexedVault(this.conn, from, vaultId))
    } catch (error) {
      logRuntimeError('index.rekey_failed', error)
      // Rolled back, nothing moved: the superseded ids are retired and the vault is built afresh.
      return null
    }
    this.indexes.delete(from)
    this.indexes.delete(vaultId)
    return { from, indexVersion: vaultIndexVersion({ conn: this.conn, scope: vaultId }) }
  }

  /**
   * Other vault ids indexed from `root` whose folder now carries `vaultId` instead (the vault
   * was stamped with its durable id while another already held rows, or a copy was given its
   * own): their rows can never be read again, so they are deleted, one transaction per vault.
   */
  private retireSupersededVaults(vaultId: string, root: string): string[] {
    const retired: string[] = []
    for (const other of this.supersededVaults(vaultId, root)) {
      this.dropVault(other, root)
      retired.push(other)
    }
    return retired
  }

  /**
   * The device no longer knows the vault at `root` (its trust was revoked, or it left the
   * device's vault registry): every vault id indexed from that folder loses its rows, its
   * embeddings and its record, one transaction per vault. A window unmounting a vault does not
   * come here: a vault the device still knows keeps its rows, so reopening it is instant.
   */
  forgetVaultRoot(root: string): { root: string; forgotten: string[] } {
    const forgotten: string[] = []
    for (const vault of indexedVaultRoots(this.conn)) {
      if (!oneIndexFolder(vault.root, root)) continue
      this.dropVault(vault.vaultId, vault.root)
      this.readSinceCommit.delete(vault.vaultId)
      forgotten.push(vault.vaultId)
    }
    return { root, forgotten }
  }

  private dropVault(vaultId: string, root: string) {
    const index = this.indexFor(vaultId)
    this.conn.transaction(() => {
      index.indexWorkspace([], [], [], root)
      index.pruneStaleObjectEmbeddings?.()
      forgetIndexedVault({ conn: this.conn, vaultId })
    })
    this.indexes.delete(vaultId)
  }

  /**
   * Reindexes the changed paths of a vault in one transaction and, when every changed file
   * could be read, records `head` (the commit read before them) with it.
   */
  apply(input: { vaultId: string; root: string; changes: readonly VaultIndexChange[]; head?: string | null; source: IndexWriteSource; covered?: readonly string[] }): IndexWriteResult {
    const result = this.applyBatch(input)
    if (input.source === 'catch-up' && input.head && result.indexedCommit === input.head) this.forgetCaughtUpReads(input.vaultId, input.changes, input.covered ?? [])
    return result
  }

  /**
   * A catch-up recorded its commit: the paths its diff names (the ones it read, and `covered`:
   * the ones the batch just before read, a sync's report) leave `readSinceCommit` (a later
   * commit that changes them again reads them again: more reads, never fewer). A path read
   * before that the diff does not name is not in that commit (a file a sync wrote and left
   * uncommitted): it stays read, so the commit that takes it does not read it a second time.
   */
  private forgetCaughtUpReads(vaultId: string, changes: readonly VaultIndexChange[], covered: readonly string[]) {
    const read = this.readSinceCommit.get(vaultId)
    if (!read) return
    for (const change of changes) read.delete(change.path)
    for (const path of covered) read.delete(path)
    if (read.size === 0) this.readSinceCommit.delete(vaultId)
  }

  private applyBatch(input: { vaultId: string; root: string; changes: readonly VaultIndexChange[]; head?: string | null; source: IndexWriteSource }): IndexWriteResult {
    const data = loadVaultIndexPaths(this.platform.files, input.root, input.changes)
    const index = this.indexFor(input.vaultId)
    const head = data.errors.length === 0 ? input.head ?? null : null
    const batch = this.batch(input.vaultId, () => {
      // In sub-batches of 5,000 inside the one transaction (PF3): a sync or catch-up of 40,000
      // changed files never makes one statement batch of them all.
      const written = [
        ...sqlInListChunks(data.deletedPaths, applySubBatchSize).flatMap((deletedPaths) => index.indexWorkspaceDelta({ root: input.root, objects: [], chats: [], deletedPaths })),
        ...sqlInListChunks(data.objects, applySubBatchSize).flatMap((objects) => index.indexWorkspaceDelta({ root: input.root, objects, chats: [], deletedPaths: [] })),
        ...sqlInListChunks(data.chats, applySubBatchSize).flatMap((chats) => index.indexWorkspaceDelta({ root: input.root, objects: [], chats, deletedPaths: [] })),
      ]
      if (head) recordIndexedVaultCommit(index, head)
      // A catch-up runs on a vault built before (it records a commit): it serves reads.
      if (input.source === 'catch-up') markVaultBuilt({ conn: this.conn, vaultId: input.vaultId })
      return written
    }, data.objects)
    this.count(input.vaultId, batch.changed, input.changes.map((change) => change.path), input.source)
    this.noteRead(input.vaultId, input.root, input.changes, data.errors)
    return this.result(input.vaultId, input.source, batch, { read: data.objects.length + data.chats.length, deleted: data.deletedPaths.length, errors: data.errors })
  }

  /** The paths a batch read (every change but the files it could not read) join `readSinceCommit`. */
  private noteRead(vaultId: string, root: string, changes: readonly VaultIndexChange[], errors: readonly VaultIndexReadError[]) {
    const prefix = `${trimTrailingSlashes(root)}/`
    const failed = new Set(errors.map((error) => error.path.startsWith(prefix) ? error.path.slice(prefix.length) : error.path.replace(/^\/+/u, '')))
    let read = this.readSinceCommit.get(vaultId)
    for (const change of changes) {
      if (failed.has(change.path)) {
        read?.delete(change.path)
        continue
      }
      if (!read) {
        read = new Set()
        this.readSinceCommit.set(vaultId, read)
      }
      read.add(change.path)
    }
  }

  /**
   * Rebuilds a vault from all its files (the first index of a vault, or one whose recorded
   * commit the repository no longer has): in one transaction, or in transactions of
   * `rebuildChunkSize` objects followed by one that deletes the rows of files that are gone,
   * records the commit and marks the vault built (until then a first build answers
   * unavailable; an interrupted rebuild records no commit, so the next open rebuilds again and
   * skips what is unchanged). A scan with read errors upserts what it read and deletes
   * nothing, and records no commit (the next open catches up again).
   */
  rebuild(input: { vaultId: string; root: string; head: string | null }): IndexWriteResult {
    const index = this.indexFor(input.vaultId)
    const rebuild = index.startRebuild(input.root)
    const chunkSize = this.rebuildChunkSize
    const scan = () => loadVaultIndexData(this.platform.files, input.root, chunkSize ? { chunkSize, onChunk: (objects) => this.addRebuildChunk(rebuild, objects) } : {})
    // Chunked: each chunk commits as it is read, and the batch is the last step; otherwise the
    // scan runs inside the batch's one transaction.
    const scanned: { data: VaultIndexData | null } = { data: chunkSize ? scan() : null }
    const batch = this.batch(input.vaultId, () => {
      const data = scanned.data ?? scan()
      scanned.data = data
      const complete = data.errors.length === 0
      rebuild.add(data.objects, data.chats)
      const written = rebuild.finish({ pruneMissing: complete })
      recordIndexedVaultCommit(index, complete ? input.head : null)
      // Built, read errors or not: what could be read answers reads (an unreadable file keeps
      // no row, and the next catch-up or change tries it again).
      markVaultBuilt({ conn: this.conn, vaultId: input.vaultId })
      return written
    })
    this.count(input.vaultId, batch.changed, [])
    this.readSinceCommit.delete(input.vaultId)
    return this.result(input.vaultId, 'rebuild', batch, { read: rebuild.read, deleted: 0, errors: scanned.data?.errors ?? [] })
  }

  /** One committed chunk of a rebuild, then a PASSIVE checkpoint, so the next chunk reuses the WAL
   *  from its start instead of growing it (PF12). */
  private addRebuildChunk(rebuild: IndexRebuild, objects: readonly WorkspaceObject[]) {
    rebuild.add(objects, [])
    walCheckpoint(this.conn, 'PASSIVE')
  }

  /**
   * A queue commit made `head` (STORE-11). The vault's recorded commit may only advance to a
   * commit whose every changed path the index has read: `changes` is what git says changed
   * from `from` (the commit the owner holds the vault at) to `head`, which for a snapshot
   * can hold more than the queue's own writes. Paths in `pending` are the queue's own uncommitted writes
   * and stay skipped. No other app edits the vault, so every write reaches the
   * writer as a batch: the commit also skips the paths a batch read since the recorded commit
   * (`readSinceCommit`), so a save is read once and the commit reads only what no batch read
   * (crash residue, a bootstrap rewrite). When the
   * recorded commit is not `from` any more nothing changes, and the next commit or catch-up
   * diffs from the one recorded.
   */
  recordCommit(input: { vaultId: string; root: string; from: string; head: string; changes: readonly VaultIndexChange[]; pending: readonly string[] }): IndexWriteResult {
    const index = this.indexFor(input.vaultId)
    const unchanged = () => this.result(input.vaultId, 'commit', { changed: [], indexVersion: vaultIndexVersion({ conn: this.conn, scope: input.vaultId }), transitions: [] }, { read: 0, deleted: 0, errors: [] })
    if (indexedVaultCommit(index) !== input.from) return unchanged()
    const pending = new Set(input.pending)
    const read = this.readSinceCommit.get(input.vaultId)
    const toRead = input.changes.filter((change) => !pending.has(change.path) && !read?.has(change.path))
    let result: IndexWriteResult
    if (toRead.length === 0) {
      recordIndexedVaultCommit(index, input.head)
      result = unchanged()
    } else {
      result = this.applyBatch({ vaultId: input.vaultId, root: input.root, changes: toRead, head: input.head, source: 'commit' })
    }
    if (result.indexedCommit === input.head) {
      // Recorded: what batches read is in `head` now, except paths written after it.
      const kept = [...this.readSinceCommit.get(input.vaultId) ?? []].filter((path) => pending.has(path))
      if (kept.length > 0) this.readSinceCommit.set(input.vaultId, new Set(kept))
      else this.readSinceCommit.delete(input.vaultId)
    }
    return result
  }

  /**
   * A window's write to an app-local store (usage telemetry, semantic-search vectors), never
   * vault-derived rows. `changed`: embedding reads of the vault changed (the service tells its
   * windows); the vault's index version is not bumped by it.
   */
  store(command: IndexStoreCommand): { vaultId: string; indexVersion: number; changed: boolean } {
    const version = () => vaultIndexVersion({ conn: this.conn, scope: command.vaultId })
    switch (command.kind) {
      case 'log-usage':
        insertUsageRecord(this.conn, command.record as unknown as UsageRecord)
        return { vaultId: command.vaultId, indexVersion: version(), changed: false }
      case 'embeddings-upsert': {
        const index = this.indexFor(command.vaultId)
        const rows = command.rows.map((row) => ({ ...row, kind: row.kind as ReadModelListKind }))
        this.conn.transaction(() => index.upsertObjectEmbeddings(command.model, rows))
        return { vaultId: command.vaultId, indexVersion: version(), changed: rows.length > 0 }
      }
      case 'embeddings-prune': {
        const pruned = this.indexFor(command.vaultId).pruneStaleObjectEmbeddings()
        return { vaultId: command.vaultId, indexVersion: version(), changed: pruned > 0 }
      }
      case 'embeddings-clear':
        this.indexFor(command.vaultId).clearObjectEmbeddings()
        return { vaultId: command.vaultId, indexVersion: version(), changed: true }
    }
  }

  checkpoint(mode: WalCheckpointMode) {
    return walCheckpoint(this.conn, mode)
  }

  vaults(): IndexedVault[] {
    return indexedVaultStates(this.conn)
  }

  close() {
    this.indexes.clear()
    this.conn.close()
  }

  /**
   * One write batch: `write` and the vault's index version bump (when rows changed), in one
   * transaction. `objects`: what it writes; the reported fields of those are read before and
   * after the write (`transitions`).
   */
  private batch(vaultId: string, write: () => IndexLogEntry[], objects: readonly WorkspaceObject[] = []): Batch {
    return this.conn.transaction(() => {
      const watched = watchedFields(objects)
      const before = this.fieldValues(vaultId, watched)
      const changed = changedObjects(write())
      const indexVersion = changed.length > 0
        ? bumpVaultIndexVersion({ conn: this.conn, vaultId })
        : vaultIndexVersion({ conn: this.conn, scope: vaultId })
      const after = this.fieldValues(vaultId, watched)
      const transitions: IndexFieldTransition[] = []
      for (const { kind, ids, fields } of watched) {
        for (const id of ids) {
          const previous = before.get(kind)?.[id]
          const next = after.get(kind)?.[id]
          if (!previous || !next) continue
          for (const { field, reported } of fields) {
            const was = previous[field] ?? ''
            const now = next[field] ?? ''
            if (was !== now && (reported?.(was, now) ?? true)) transitions.push({ kind, id, field, before: was, after: now })
          }
        }
      }
      return { changed, indexVersion, transitions }
    })
  }

  private fieldValues(vaultId: string, watched: readonly WatchedFields[]) {
    const values = new Map<ReadModelListKind, Record<string, Record<string, string>>>()
    for (const { kind, ids, fields } of watched) values.set(kind, queryObjectColumnValues(readModelDb(this.conn, vaultId), kind, ids, fields.map((entry) => entry.field)))
    return values
  }

  private count(vaultId: string, changed: readonly IndexChangedObject[], paths: readonly string[], source?: IndexWriteSource) {
    this.stats.writeBatches += 1
    this.stats.indexedByVault[vaultId] = (this.stats.indexedByVault[vaultId] ?? 0) + changed.length
    const byPath = (this.stats.indexedPaths[vaultId] ??= {})
    const commitReads = source === 'commit' ? (this.stats.commitReadPaths[vaultId] ??= {}) : null
    for (const path of new Set(paths)) {
      byPath[path] = (byPath[path] ?? 0) + 1
      if (commitReads) commitReads[path] = (commitReads[path] ?? 0) + 1
    }
  }

  private result(vaultId: string, source: IndexWriteSource, batch: Batch, counts: Pick<IndexWriteResult, 'read' | 'deleted' | 'errors'>): IndexWriteResult {
    const walFrames = walCheckpoint(this.conn, 'PASSIVE').log
    return { vaultId, source, ...batch, ...counts, walFrames, indexedCommit: indexedVaultCommit(this.indexFor(vaultId)) }
  }
}
