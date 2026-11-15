/**
 * The boot pipeline of a vault the mounted-vault session owns (every mounted
 * vault except the React-booted primary; see mountedVaultSession.ts). Loaded on
 * demand by `session.mount()`, so it stays out of the startup chunk.
 *
 * The runtime writes only its own state: its records, its settings and errors; the device index owner indexes the vault (READ-6). Queue / sync events
 * reach it routed by vault id, then canonical root, and refreshes are serialized.
 * Its write coordinator refuses any other vault's root.
 */
import type { Dispatch, SetStateAction } from 'react'
import { sameVaultRoot, type MountedVaultIdentity } from '../domain/vaultEventRouting'
import type { VaultChangeEvent, WorkspaceObject } from '../domain/types'
import type { PlatformApi } from '../platform/platformApiTypes'
import { emitInvariantProbe } from '../platform/invariantProbe'
import { applyScopedVaultReindex } from '../services/scopedVaultReindex'
import { loadEffectiveVaultSettings } from '../services/vaultIdentityService'
import { carryRecordedVaultIdAdoptions } from '../services/vaultIdAdoptionRecord'
import { adoptDiskBasesForCleanObjects, forgetObjectBasesUnder } from '../services/vaultObjectBaseRevisions'
import type { VaultSettings } from '../services/vaultSettings'
import type { VaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { createAppVaultWriteCoordinator } from './appVaultWriteCoordinator'
import { writeFollowUpReader } from '../services/readModel/client/writeFollowUpReader'
import { awaitDeviceIndexWrites, deviceIndexVaultReady } from '../services/deviceIndexService'
import { CopiedVaultError } from '../domain/vaultPathIdentity'
import { createLocalObjectMergeHints } from '../services/localObjectMergeHints'
import type { MountedVaultError, MountedVaultRuntime } from './mountedVaultRuntime'
import type { MountedVaultSyncRegistry } from '../domain/vaultEventRouting'
import type { VaultWatchResult } from '../domain/vaultWatch'
import type { SyncEvent } from './syncBridge'
import { syncEventTargetsVault } from './syncEventVaultFilter'
import { classifyVaultChange, dispatchChatChanges, vaultChangesForVault } from './vaultChangeClassification'
import { syncReportedVaultChanges } from './syncReportedVaultChanges'
import { asError, errorMessageOr } from '../domain/errors'
import { vaultFormatMarkerPath } from '../domain/vaultFormat'
import { VaultUnavailableError, vaultOpenElsewhereMessage, vaultReadOnlyMessage, vaultUnavailableReason } from '../domain/vaultWatch'
import { showRestoreRecoveredNotice, showVaultReadErrors } from './appNoticeStore'
import { pushToMapList } from '../domain/mapList'
import { serialChain } from '../domain/keyedSerial'
import { logRuntimeError } from '../services/logger'
import { nowMs } from '../domain/dateKeys'

/** A runtime the session owns (every mounted vault except the React-booted primary). */
export class OwnedVaultRuntime {
  readonly vaultId: string
  readonly path: string
  private objects: WorkspaceObject[] = []
  private persistedIds = new Set<string>()
  private readonly hintsRef = { current: createLocalObjectMergeHints() }
  private settings: VaultSettings | null
  private readonly errors = new Map<string, MountedVaultError>()
  private status: 'booting' | 'ready' = 'booting'
  private cached: MountedVaultRuntime | null = null
  private readonly refreshChain = serialChain()
  private readonly disposers: Array<() => void> = []
  private disposed = false
  readonly writeCoordinator: VaultWriteCoordinator

  private readonly session: { mountedVaults: () => MountedVaultIdentity[]; changed: () => void }

  constructor(
    identity: MountedVaultIdentity,
    settings: VaultSettings,
    session: { mountedVaults: () => MountedVaultIdentity[]; changed: () => void },
  ) {
    this.session = session
    this.vaultId = identity.vaultId
    this.path = identity.path
    this.settings = settings
    this.writeCoordinator = this.guardedWriteCoordinator(createAppVaultWriteCoordinator({
      vaultPath: this.path,
      setWorkspaceObjects: this.setWorkspaceObjects,
      setPersistedObjectIds: this.setPersistedObjectIds,
      localObjectMergeHintsRef: this.hintsRef,
      onIncomingWorkspaceObjects: this.adoptDiskBases,
      // The reads after this runtime's own writes (note-asset cleanup) see them.
      readModel: this.followUpReader,
    }))
  }

  /** The reads after this runtime's writes (the device index, read-your-writes). */
  private readonly followUpReader = writeFollowUpReader(() => this.vaultId)

  /**
   * Objects reloaded from disk (watcher, sync, a save's own read-back, a full
   * reload) become the save base of this runtime's next write of them, as the
   * primary pipeline does for clean objects. A mounted vault holds no unsaved
   * drafts (it is written only with whole objects, e.g. quick entry), so every
   * reloaded object is clean; without this the base stayed at the first version
   * read and a later write of a field changed on disk was refused as a conflict.
   */
  private readonly adoptDiskBases = (objects: readonly WorkspaceObject[]) => {
    adoptDiskBasesForCleanObjects(this.path, objects, () => false)
  }

  private readonly setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>> = (action) => {
    this.objects = typeof action === 'function' ? action(this.objects) : action
    this.changed()
  }

  private readonly setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>> = (action) => {
    this.persistedIds = typeof action === 'function' ? action(this.persistedIds) : action
    this.changed()
  }

  private changed() {
    this.cached = null
    this.session.changed()
  }

  private setError(source: string, error: MountedVaultError | null) {
    if (error) this.errors.set(source, error)
    else this.errors.delete(source)
    this.changed()
  }

  /** The runtime value; a stable object until something in it changes. */
  snapshot(): MountedVaultRuntime {
    if (this.cached) return this.cached
    const persistedIds = this.persistedIds
    this.cached = {
      vaultId: this.vaultId,
      path: this.path,
      records: {
        workspaceObjects: this.objects,
        persistedObjectIds: persistedIds,
        isWorkspaceObjectPersisted: (objectId) => Boolean(objectId && persistedIds.has(objectId)),
      },
      writeCoordinator: this.writeCoordinator,
      settings: this.settings,
      errors: [...this.errors.values()],
      status: this.status,
    }
    return this.cached
  }

  /** Every write names its root; a runtime refuses any root but its own vault's. */
  private guardedWriteCoordinator(inner: VaultWriteCoordinator): VaultWriteCoordinator {
    const assertOwnRoot = (root: string) => {
      if (!sameVaultRoot(root, this.path)) {
        throw new Error(`Refusing to write to another vault (${root}) through the runtime of ${this.path}.`)
      }
    }
    const guard = <Args extends [string, ...unknown[]], Result>(write: (...args: Args) => Promise<Result>) =>
      (...args: Args) => {
        try {
          assertOwnRoot(args[0])
        } catch (error) {
          return Promise.reject(asError(error))
        }
        return write(...args)
      }
    return {
      saveObject: guard(inner.saveObject),
      deleteObject: guard(inner.deleteObject),
      saveObjectMutation: guard(inner.saveObjectMutation),
      deleteObjectMutation: guard(inner.deleteObjectMutation),
      movePathMutation: guard(inner.movePathMutation),
      writeVaultFile: guard(inner.writeVaultFile),
      moveVaultFile: guard(inner.moveVaultFile),
      deleteVaultFile: guard(inner.deleteVaultFile),
      runJob: (root, job) => {
        try {
          assertOwnRoot(root)
        } catch (error) {
          return Promise.reject(asError(error))
        }
        return inner.runJob(root, job)
      },
      flush: () => inner.flush(),
      failedWriteCount: () => inner.failedWriteCount?.() ?? 0,
      failureSince: (target, since) => inner.failureSince?.(target, since),
    }
  }

  private identity(): MountedVaultIdentity {
    return { vaultId: this.vaultId, path: this.path }
  }

  /** Serialize refreshes: the records apply each change in order. */
  private enqueue(task: () => Promise<void>) {
    const run = async () => {
      if (this.disposed) return
      try {
        await task()
      } catch (error) {
        this.setError('refresh', { source: 'refresh', path: this.path, message: errorMessageOr(error, 'Unable to refresh the vault.') })
      }
    }
    return this.refreshChain.run(run)
  }

  /** `watch`: the session already opened the folder (watchVault) before reading its identity. */
  async boot(api: PlatformApi, opened?: VaultWatchResult) {
    this.subscribe(api)
    await this.enqueue(async () => {
      // An adoption no settings owner carried moves the vault's device-local settings now, before they are read.
      await carryRecordedVaultIdAdoptions(this.path, this.settings?.vaultId).catch((error: unknown) => logRuntimeError('vault.id_adoptions_carry_failed', error))
      const watch = opened ?? await api.watchVault?.(this.path)
      const unavailable = vaultUnavailableReason(watch)
      if (unavailable) throw new VaultUnavailableError(this.path, unavailable)
      const openElsewhere = vaultOpenElsewhereMessage(watch)
      if (openElsewhere) this.setError('instance-lock', { source: 'instance-lock', path: '.poutine/instance-owner.json', message: openElsewhere })
      const readOnly = vaultReadOnlyMessage(watch)
      if (readOnly) this.setError('vault-format', { source: 'vault-format', path: vaultFormatMarkerPath, message: readOnly })
      showRestoreRecoveredNotice(this.path, watch)
      // The device index owner indexes the vault; this runtime holds no index.
      await this.bootFromDeviceIndex(api)
      this.status = 'ready'
      emitInvariantProbe({ type: 'vault-ready', root: this.path })
      this.changed()
    })
  }

  /** Waits until the device index owner has the vault built and caught up, then reads its persisted object ids through it. */
  private async bootFromDeviceIndex(api: PlatformApi) {
    // After its writes: the session may just have stamped it or given a copy its own id.
    const ready = await deviceIndexVaultReady(this.path, api, { afterWrites: true })
    if (this.disposed) return
    if (!ready.ok) {
      this.setError('device-index', { source: 'device-index', path: '.poutine/device-index', message: ready.code === 'vault-root-conflict' ? new CopiedVaultError(this.path, ready.existingRoot, ready.vaultId, false).message : ready.message })
      return
    }
    // The files the owner could not read: one notice each, until a read of the file succeeds (SE4).
    showVaultReadErrors(this.path, null, ready.readErrors ?? [])
    const ids = await this.followUpReader.withScope(ready.vaultId).query('persistedObjectIds', {}).catch((error: unknown) => { logRuntimeError('index.persisted_ids_failed', error); return null })
    if (this.disposed) return
    this.persistedIds = new Set(ids ?? [])
    this.setError('device-index', ids === null ? { source: 'device-index', path: '.poutine/device-index', message: 'The device index could not list the vault\'s objects.' } : null)
  }

  private subscribe(api: PlatformApi) {
    const offChanged = api.onVaultChanged?.((changedRoot, change) => {
      const changes = vaultChangesForVault(changedRoot, Array.isArray(change) ? change : change ? [change] : [], this.identity(), this.session.mountedVaults())
      if (changes.length > 0) void this.enqueue(() => this.applyChanges(changes))
    })
    // A sync's report of what it changed (STORE-9: nothing watches the vault).
    const offSync = api.onLanSyncEvent?.((event: SyncEvent) => {
      if (!syncEventTargetsVault(event, { vaultPath: this.path, vaultId: this.vaultId }, this.session.mountedVaults())) return
      const changes = syncReportedVaultChanges(this.path, event)
      if (changes === null) {
        // The sync couldn't say what it changed: the owner reindexes the whole vault; once it
        // has, the records are read again through it (as after a restore).
        void this.enqueue(async () => {
          await awaitDeviceIndexWrites(this.path, api)
          if (this.disposed) return
          this.objects = []
          await this.bootFromDeviceIndex(api)
          this.changed()
        })
        return
      }
      if (changes.length > 0) void this.enqueue(() => this.applyChanges(changes))
    })
    const offReplaced = api.onVaultReplaced?.((event) => {
      if (!sameVaultRoot(event.root, this.path)) return
      void this.enqueue(async () => {
        // The owner catches the restored vault up; the records are read again on demand.
        this.objects = []
        await this.bootFromDeviceIndex(api)
        this.changed()
      })
    })
    for (const off of [offChanged, offSync, offReplaced]) {
      if (off) this.disposers.push(off)
    }
  }

  private async applyChanges(changes: VaultChangeEvent[]) {
    const scopes = new Map<string, VaultChangeEvent[]>()
    for (const change of changes) {
      const scope = classifyVaultChange(this.path, change)
      if (scope === 'ignore') continue
      pushToMapList(scopes, scope, change)
    }
    const objectChanges = scopes.get('objects') ?? []
    if (objectChanges.length > 0) {
      // The scoped update only refreshes the records (the owner indexes the paths).
      await applyScopedVaultReindex({
        root: this.path,
        setWorkspaceObjects: this.setWorkspaceObjects,
        setPersistedObjectIds: this.setPersistedObjectIds,
        hints: this.hintsRef.current,
        nowMs: () => nowMs(),
        onIncomingWorkspaceObjects: this.adoptDiskBases,
        reportReadErrors: showVaultReadErrors,
      }, objectChanges.map((change) => ({ path: change.relativePath, status: change.event === 'unlink' ? 'D' : 'M' })))
    }
    const chatChanges = scopes.get('chat') ?? []
    if (chatChanges.length > 0) dispatchChatChanges(chatChanges)
    if (scopes.has('settings')) {
      this.settings = await loadEffectiveVaultSettings(this.path)
      this.changed()
    }
  }

  /** Teardown order from the design doc; resolves once the records are released. */
  async teardown(api: PlatformApi | null, syncRegistry?: MountedVaultSyncRegistry, options: { handover?: boolean } = {}) {
    this.disposed = true
    for (const off of this.disposers.splice(0)) off()
    await this.refreshChain.settled()
    // The flush ends with main's queue drained: every write of this vault committed (STORE-9).
    await this.writeCoordinator.flush().catch((error: unknown) => { logRuntimeError('vault.unmount_flush_failed', error) })
    // Handover: the window's primary pipeline now holds this vault's mount, lock and
    // sync context (both are per window); releasing them here would drop its mount.
    if (!options.handover) {
      // best-effort: unregistering sync during teardown must not block the rest
      await Promise.resolve(syncRegistry?.unregister(this.identity())).catch(() => undefined)
      // best-effort: unwatching a vault during teardown must not block the rest
      await api?.unwatchVault?.(this.path).catch(() => undefined)
      // Every write of the vault is flushed and it has no panels here: its save bases go with it.
      forgetObjectBasesUnder(this.path)
    }
    this.objects = []
    this.persistedIds = new Set()
    this.hintsRef.current = createLocalObjectMergeHints()
    this.cached = null
  }
}
