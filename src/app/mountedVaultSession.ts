/**
 * The mounted-vault session (multi-vault runtime, docs/multi-vault-session-design.md).
 *
 * The single owner of every mounted vault's runtime, keyed by durable vaultId:
 * - the primary vault's runtime is published by the React boot (useVaultBoot +
 *   VaultRecordsProvider own its state; `publishPrimary`);
 * - any other vault is mounted here (`mount`) and boots its OWN runtime — its
 *   records, read-model source, write coordinator, settings, members and errors —
 *   and never writes window-global state;
 * - every queue change / sync / index event is routed to the runtime it belongs to by
 *   vault id, then canonical root (src/domain/vaultEventRouting.ts);
 * - `unmount` tears a runtime down in order: event subscriptions → pending writes
 *   → git commit flush → sync deregistration → mount + instance lock → records
 *   release. The vault's index is the device index owner's (READ-6): unmounting
 *   closes nothing of it.
 *
 * Framework-agnostic on purpose: the same session runs on desktop and iOS (the
 * platform API routes file, index and sync calls by vault root).
 */
import { createChangeSignal } from '../domain/externalStore'
import { canonicalVaultRoot, sameVaultRoot, type MountedVaultIdentity, type MountedVaultSyncRegistry } from '../domain/vaultEventRouting'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { ensureVaultIdentity, giveVaultNewIdentity } from '../services/vaultIdentityService'
import { CopiedVaultError, vaultIdForPath } from '../domain/vaultPathIdentity'
import { VaultUnavailableError, vaultUnavailableReason, type VaultWatchResult } from '../domain/vaultWatch'
import type { MountedVaultRuntime, MountedVaultRuntimesApi, MountedVaultSession, MountVaultOptions } from './mountedVaultRuntime'
import type { OwnedVaultRuntime } from './mountedVaultRuntimeBoot'
import { logRuntimeError } from '../services/logger'

export type { MountedVaultSession }

export type MountedVaultSessionDeps = {
  api?: () => PlatformApi | null
  syncRegistry?: MountedVaultSyncRegistry
  /**
   * Another folder that still carries `vaultId` (the registry's record for that
   * id, verified on disk), or null. A hit means `path` is a copy (M2).
   */
  originalFolderFor?: (vaultId: string, path: string) => Promise<string | null>
}

/** The session snapshot with the React-booted primary runtime merged in (primary first). */
export function mergePrimaryRuntime(api: MountedVaultRuntimesApi, primary: MountedVaultRuntime | null): MountedVaultRuntimesApi {
  if (!primary) return api
  const current = api.runtimes.get(primary.vaultId)
  if (current === primary && api.primaryVaultId === primary.vaultId) return api
  const runtimes = new Map<string, MountedVaultRuntime>([[primary.vaultId, primary]])
  for (const [vaultId, runtime] of api.runtimes) {
    if (vaultId !== primary.vaultId && vaultId !== api.primaryVaultId) runtimes.set(vaultId, runtime)
  }
  return { runtimes, primaryVaultId: primary.vaultId }
}

export function createMountedVaultSession(deps: MountedVaultSessionDeps = {}): MountedVaultSession {
  const apiFor = deps.api ?? platformApi
  const owned = new Map<string, OwnedVaultRuntime>()
  const mounting = new Map<string, Promise<MountedVaultRuntime>>()
  const changes = createChangeSignal()
  let primary: MountedVaultRuntime | null = null
  let snapshot: MountedVaultRuntimesApi | null = null

  function changed() {
    snapshot = null
    changes.notify()
  }

  function getSnapshot(): MountedVaultRuntimesApi {
    if (snapshot) return snapshot
    const runtimes = new Map<string, MountedVaultRuntime>()
    if (primary) runtimes.set(primary.vaultId, primary)
    for (const [vaultId, runtime] of owned) {
      if (!runtimes.has(vaultId)) runtimes.set(vaultId, runtime.snapshot())
    }
    snapshot = { runtimes, primaryVaultId: primary?.vaultId ?? runtimes.keys().next().value ?? '' }
    return snapshot
  }

  function mountedVaults(): MountedVaultIdentity[] {
    return [...getSnapshot().runtimes.values()].map((runtime) => ({ vaultId: runtime.vaultId, path: runtime.path }))
  }

  const sessionHandle = { mountedVaults, changed }

  /** `handover`: the primary pipeline took this vault over — keep its watcher and sync context. */
  async function unmountOwned(vaultId: string, options: { handover?: boolean } = {}) {
    const runtime = owned.get(vaultId)
    if (!runtime) return
    owned.delete(vaultId)
    changed()
    await runtime.teardown(apiFor(), deps.syncRegistry, options)
  }

  /** A folder that still carries `vaultId` other than `path` — mounted here, or known elsewhere. */
  async function originalFolder(vaultId: string, path: string): Promise<{ path: string; mounted: boolean } | null> {
    const mounted = getSnapshot().runtimes.get(vaultId)
    if (mounted) return sameVaultRoot(mounted.path, path) ? null : { path: mounted.path, mounted: true }
    const known = await deps.originalFolderFor?.(vaultId, path).catch((error: unknown) => { logRuntimeError('vault.original_folder_read_failed', error); return null })
    return known && !sameVaultRoot(known, path) ? { path: known, mounted: false } : null
  }

  async function mountPath(path: string, options: MountVaultOptions): Promise<MountedVaultRuntime> {
    const api = apiFor()
    if (!api) throw new Error('Vault API is unavailable.')
    // Open the folder with the platform first (desktop: instance lock + vault-open repair; iOS: the
    // native mount, without which every file call under the root is refused) — its
    // identity cannot be read before that. Given back when the mount does not go ahead.
    const watch = await api.watchVault?.(path)
    // Another instance owning the vault is reported by the runtime; a folder that is gone
    // (SE2) or any other typed refusal (SE3; iOS: the folder cannot be mounted) stops here.
    const unavailable = vaultUnavailableReason(watch)
    if (unavailable) throw new VaultUnavailableError(path, unavailable)
    let booting = false
    try {
      let settings = await ensureVaultIdentity(path)
      let vaultId = settings.vaultId || vaultIdForPath(path)
      const original = settings.vaultId ? await originalFolder(vaultId, path) : null
      if (original) {
        if (!options.newIdentityForCopy) throw new CopiedVaultError(path, original.path, vaultId, original.mounted)
        settings = await giveVaultNewIdentity(path)
        vaultId = settings.vaultId as string
      }
      const existing = getSnapshot().runtimes.get(vaultId)
      if (existing) {
        // best-effort: unwatching a duplicate path must not block the vault already open
        if (!sameVaultRoot(existing.path, path)) await api.unwatchVault?.(path).catch(() => undefined)
        return existing
      }
      // The boot pipeline loads on demand (startup chunk budget).
      const { OwnedVaultRuntime: Runtime } = await import('./mountedVaultRuntimeBoot')
      const raced = getSnapshot().runtimes.get(vaultId)
      if (raced) return raced
      const runtime = new Runtime({ vaultId, path }, settings, sessionHandle)
      owned.set(vaultId, runtime)
      changed()
      booting = true
      return await bootOwned(api, runtime, vaultId, path, watch)
    } catch (error) {
      // best-effort: unwatching a mount that failed to boot must not hide that error
      if (!booting) await api.unwatchVault?.(path).catch(() => undefined)
      throw error
    }
  }

  async function bootOwned(api: PlatformApi, runtime: OwnedVaultRuntime, vaultId: string, path: string, watch: VaultWatchResult | undefined): Promise<MountedVaultRuntime> {
    try {
      await runtime.boot(api, watch)
      await deps.syncRegistry?.register({ vaultId, path })
    } catch (error) {
      await unmountOwned(vaultId)
      throw error
    }
    return owned.get(vaultId)?.snapshot() ?? runtime.snapshot()
  }

  return {
    getSnapshot,
    subscribe(listener) {
      return changes.subscribe(listener)
    },
    runtime: (vaultId) => getSnapshot().runtimes.get(vaultId) ?? null,
    mountedVaults,
    publishPrimary(runtime) {
      if (runtime === primary) return
      primary = runtime
      // The primary pipeline now owns this vault (brought forward / switched to):
      // drop the duplicate owned runtime but hand its watcher and sync context over —
      // both are per window, and the primary boot already claimed them.
      if (runtime && owned.has(runtime.vaultId)) void unmountOwned(runtime.vaultId, { handover: true })
      changed()
    },
    mount(requestedPath, options = {}) {
      const path = canonicalVaultRoot(requestedPath)
      const mounted = [...getSnapshot().runtimes.values()].find((runtime) => sameVaultRoot(runtime.path, path))
      if (mounted) return Promise.resolve(mounted)
      const pending = mounting.get(path)
      if (pending) return pending
      const run = mountPath(path, options).finally(() => { mounting.delete(path) })
      mounting.set(path, run)
      return run
    },
    unmount: (vaultId) => unmountOwned(vaultId),
    async dispose() {
      for (const vaultId of [...owned.keys()]) await unmountOwned(vaultId)
      changes.clear()
    },
  }
}
