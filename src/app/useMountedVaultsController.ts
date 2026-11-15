import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { logRuntimeError } from '../services/logger'
import { canonicalVaultRoot, sameVaultRoot } from '../domain/vaultEventRouting'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { vaultNameFromPath } from '../domain/vaultPathIdentity'
import type { AppAction } from './appActions'
import type { ActionRegistry } from './actions/actionRegistry'
import { openObjectAction } from './actions/objectActions'
import { givePrimaryOwnIdentityAction, openVaultPathAction } from './actions/vaultActions'
import { CopiedVaultError } from '../domain/vaultPathIdentity'
import { runtimeServed, type MountedVaultRuntime, type MountedVaultRuntimesApi } from './mountedVaultRuntime'
import { normalizeAppSettingsWithVaultIdentity, windowMountedVaultIds, type VaultRecord } from '../platform/vaultIdentity'
import { createVaultRowScope, vaultBadgeFor, type OpenInVaultRequest, type VaultBadge, type VaultRowScope } from './vaultRowScope'
import { errorMessageOr } from '../domain/errors'
import { vaultMountFailureNotice, vaultUnavailableMessage } from '../domain/vaultWatch'
import { compareText } from '../domain/appLocale'
import { compareCodePoints } from '../domain/compareCodePoints'

export type MountedVaultEntry = {
  vaultId: string
  name: string
  path: string
  primary: boolean
  status: 'booting' | 'ready'
  badge: VaultBadge
  errors: string[]
}

/** `needsRepick`: iOS could not reopen the folder's remembered access (stale bookmark) — pick it again. */
type KnownVaultEntry = { vaultId: string; name: string; path: string; needsRepick?: boolean }

/** A folder that is a copy of another folder's vault; `primary`: the window's own vault (not a mount). */
export type PendingCopiedVault = { path: string; originalPath: string; name: string; primary?: boolean }

export type MountedVaultsController = {
  /** The window's mounted vaults, primary first. */
  mounted: MountedVaultEntry[]
  /** Registered vaults that are not mounted (most recently opened first). */
  known: KnownVaultEntry[]
  /** A folder can be chosen to mount (desktop chooser / iOS folder picker). */
  canChooseFolder: boolean
  busy: boolean
  notice: string
  pendingCopy: PendingCopiedVault | null
  /** The window's primary vault is a copy (its boot found it; null: it is not, or no longer). */
  notePrimaryCopy: (copy: PendingCopiedVault | null) => void
  /** Badges + vault-aware openers for merged list and search rows. */
  rowScope: VaultRowScope
  mountPath: (path: string) => Promise<void>
  chooseAndMount: () => Promise<void>
  confirmCopy: () => Promise<void>
  dismissCopy: () => void
  dismissNotice: () => void
  unmount: (vaultId: string) => Promise<void>
  /** Brings a mounted vault forward as the window's primary; the current primary stays mounted. */
  makePrimary: (vaultId: string) => Promise<void>
  /** Opens an object of a mounted vault (another vault is brought forward first). */
  openInVault: (vaultId: string, request: OpenInVaultRequest) => void
  /**
   * Runs a create action in a mounted vault (another vault is brought forward first). The
   * action is data, never a closure: it runs through the window's latest `runAppAction`, with
   * the deps of the vault it creates in (a closure from before the switch would hold the old
   * primary's vault id, read model and id checks).
   */
  createInVault: (vaultId: string, action: AppAction) => void
  /** Merged lists' vault filters (list id → vault id; absent = all mounted vaults). */
  vaultFilters: Readonly<Record<string, string>>
  /** A merged list's vault filter: '' = all mounted vaults, else one vault id. */
  vaultFilterFor: (listId: string) => string
  setVaultFilter: (listId: string, vaultId: string) => void
  runtime: (vaultId: string) => MountedVaultRuntime | null
}

export type MountedVaultsControllerDeps = {
  runtimes: MountedVaultRuntimesApi
  windowId: string
  vaultRegistry: Record<string, VaultRecord>
  setVaultRegistry: Dispatch<SetStateAction<Record<string, VaultRecord>>>
  /** The primary vault is loaded (other vaults mount only then — never while the primary switches). */
  primaryReady: boolean
  /** Opens run `object.open`, switches run `vault.open-path`, and a primary copy gets its own identity through `vault.give-primary-identity`, on this registry. */
  navActions: ActionRegistry
  /** The window's current app-action runner (read when a pending create runs, never captured). */
  runAppAction: (action: AppAction) => unknown
  api?: () => PlatformApi | null
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * The window's mounted-vault set as the UI sees it (multi-vault M2): mount /
 * unmount / bring forward, the persisted `vaultIds` (restored once the primary
 * is ready), copied-vault confirmation, per-vault badges and vault-aware
 * openers. Switchers, settings, list rows and capture destinations read this;
 * only this hook talks to the session for them.
 */
/** The first wanted, unmounted vault whose remembered folder access went stale, as the notice that asks to pick it again ('' when none). */
function staleFolderNotice(input: {
  ready: boolean
  wanted: readonly string[]
  mountedIds: ReadonlyMap<string, unknown>
  vaultRegistry: Record<string, { path?: string; name?: string } | undefined>
  staleFolders: readonly string[]
}): string {
  if (!input.ready) return ''
  for (const vaultId of input.wanted) {
    const path = input.vaultRegistry[vaultId]?.path
    if (input.mountedIds.has(vaultId) || !path || !input.staleFolders.some((stale) => sameVaultRoot(stale, path))) continue
    return vaultUnavailableMessage('bookmark-stale', input.vaultRegistry[vaultId]?.name || vaultNameFromPath(path))
  }
  return ''
}

export function useMountedVaultsController(deps: MountedVaultsControllerDeps): MountedVaultsController {
  const { runtimes, windowId, vaultRegistry, setVaultRegistry, primaryReady } = deps
  const apiFor = deps.api ?? platformApi
  const session = runtimes.session
  const primaryVaultId = runtimes.primaryVaultId
  const primaryPath = runtimes.runtimes.get(primaryVaultId)?.path ?? ''
  // Vaults (other than the primary) this window wants mounted; null until read from settings.
  const [desired, setDesired] = useState<string[] | null>(null)
  const [busyCount, setBusyCount] = useState(0)
  const [notice, setNotice] = useState('')
  const [pendingCopy, setPendingCopy] = useState<PendingCopiedVault | null>(null)
  // iOS: picked folders whose remembered access went stale (listMountedFolderGrants).
  const [staleFolders, setStaleFolders] = useState<string[]>([])
  const failedRef = useRef(new Set<string>())
  // What runs once a vault that was brought forward is the ready primary (open a row, create an object).
  const [pendingAction] = useState(() => {
    let current: { vaultId: string; run: () => void } | null = null
    return { get: () => current, set: (next: { vaultId: string; run: () => void } | null) => { current = next } }
  })
  // The primary vault's copy the boot found; a dismissal hides it until another boot finds it again.
  const [primaryCopy, setPrimaryCopy] = useState<PendingCopiedVault | null>(null)
  const [vaultFilters, setVaultFilters] = useState<Record<string, string>>({})
  const persistedRef = useRef<string[] | null>(null)
  // Saves of this window's mounted set, in order. A newer set skips one that has not started.
  const mountedVaultsSave = useRef<Promise<unknown>>(Promise.resolve())
  const mountedVaultsGeneration = useRef(0)
  const isMounted = useRef(true)
  const latest = useRef(deps)
  useEffect(() => { latest.current = deps })
  useEffect(() => () => { isMounted.current = false }, [])
  // Callbacks read the newest deps through this when they run; no render-time code names the ref.
  const [readLatest] = useState(() => () => latest.current)

  const nameFor = useCallback((vaultId: string, path: string) => {
    const runtime = runtimes.runtimes.get(vaultId)
    return vaultRegistry[vaultId]?.name?.trim() || runtime?.settings?.name?.trim() || vaultNameFromPath(path)
  }, [runtimes, vaultRegistry])

  // Restore the persisted set once per window (and after the window's primary is known).
  useEffect(() => {
    if (desired !== null || !windowId || !primaryVaultId) return
    let cancelled = false
    void (async () => {
      const api = apiFor()
      const [settings, grants] = await Promise.all([
        api?.readAppSettings?.().catch((error: unknown) => { logRuntimeError('settings.mounted_vaults_read_failed', error); return null }),
        api?.listMountedFolderGrants?.().catch((error: unknown) => { logRuntimeError('settings.folder_grants_read_failed', error); return null }),
      ])
      if (cancelled) return
      setStaleFolders((grants?.grants ?? []).filter((grant) => grant.state === 'stale').map((grant) => grant.path))
      const session = settings ? normalizeAppSettingsWithVaultIdentity(settings, { windowId }).windows[windowId] : undefined
      const restored = windowMountedVaultIds(session).filter((id) => id !== primaryVaultId)
      // Already persisted: no settings write at boot (a one-vault window never writes this).
      persistedRef.current = [primaryVaultId, ...restored]
      setDesired(restored)
    })()
    return () => { cancelled = true }
  }, [apiFor, desired, primaryVaultId, windowId])

  const wanted = useMemo(() => (desired ?? []).filter((id) => id !== primaryVaultId), [desired, primaryVaultId])

  // The primary changed (switch or bring-forward): it no longer needs mounting beside itself.
  // A plain switch drops the previous primary (it was never wanted); a bring-forward wanted it.
  // Adjusted while rendering (React's derived-state pattern), not in an effect: no extra committed render.
  const [seenPrimaryId, setSeenPrimaryId] = useState(primaryVaultId)
  if (seenPrimaryId !== primaryVaultId) {
    setSeenPrimaryId(primaryVaultId)
    if (desired?.includes(primaryVaultId)) setDesired(desired.filter((id) => id !== primaryVaultId))
  }

  // Persist the set (primary first) with the records of the vaults it names.
  useEffect(() => {
    if (desired === null || !windowId || !primaryVaultId) return
    const vaultIds = [primaryVaultId, ...wanted]
    if (persistedRef.current && sameIds(persistedRef.current, vaultIds)) return
    persistedRef.current = vaultIds
    const generation = mountedVaultsGeneration.current + 1
    mountedVaultsGeneration.current = generation
    const vaults = wanted.flatMap((id) => {
      const path = vaultRegistry[id]?.path || runtimes.runtimes.get(id)?.path
      return path ? [{ id, name: vaultRegistry[id]?.name || nameFor(id, path), path }] : []
    })
    const save = apiFor()?.saveWindowMountedVaults
    const previous = mountedVaultsSave.current
    // A save main refuses leaves the window's set unsaved for the next launch: logged, the mount itself stands.
    // One save at a time, and a set replaced before its save starts is not written.
    mountedVaultsSave.current = (async () => {
      await previous
      if (mountedVaultsGeneration.current !== generation) return
      try {
        await save?.({ sessionId: windowId, vaultIds, ...(vaults.length > 0 ? { vaults } : {}) })
      } catch (error: unknown) {
        logRuntimeError('window.mounted_vaults_save_failed', error)
      }
    })()
  }, [apiFor, desired, nameFor, primaryVaultId, runtimes, vaultRegistry, wanted, windowId])

  const rememberVault = useCallback((runtime: MountedVaultRuntime) => {
    const name = runtime.settings?.name?.trim() || vaultNameFromPath(runtime.path)
    setVaultRegistry((current) => current[runtime.vaultId]?.path === runtime.path
      ? current
      : { ...current, [runtime.vaultId]: { ...current[runtime.vaultId], id: runtime.vaultId, name: current[runtime.vaultId]?.name || name, path: runtime.path } })
    setDesired((current) => {
      const list = current ?? []
      return list.includes(runtime.vaultId) ? list : [...list, runtime.vaultId]
    })
  }, [setVaultRegistry])

  const mountWithTrust = useCallback(async (path: string, options: { newIdentityForCopy?: boolean } = {}) => {
    if (!session) throw new Error('Mounting vaults is unavailable in this window.')
    const api = apiFor()
    const known = Object.values(readLatest().vaultRegistry).some((vault) => sameVaultRoot(vault.path, path))
    if (known && api?.trustKnownVault) {
      await api.trustKnownVault(path)
    }
    return session.mount(path, options)
  }, [apiFor, readLatest, session])

  const runMount = useCallback(async (path: string, options: { newIdentityForCopy?: boolean } = {}) => {
    const requested = canonicalVaultRoot(path)
    if (!requested) return
    if (primaryPath && sameVaultRoot(primaryPath, requested)) {
      setNotice('That vault is already open in this window.')
      return
    }
    setBusyCount((count) => count + 1)
    try {
      const runtime = await mountWithTrust(requested, options)
      failedRef.current.delete(runtime.vaultId)
      // A re-picked folder: drop the stale grant of its old location (a new pick replaces a same-path one).
      const oldPath = readLatest().vaultRegistry[runtime.vaultId]?.path
      if (oldPath && !sameVaultRoot(oldPath, runtime.path) && staleFolders.some((stale) => sameVaultRoot(stale, oldPath))) {
        void apiFor()?.forgetMountedFolderGrant?.(oldPath).catch((error) => logRuntimeError('vault.grant_forget_failed', error))
      }
      setStaleFolders((current) => current.filter((stale) => !sameVaultRoot(stale, runtime.path) && !(oldPath && sameVaultRoot(stale, oldPath))))
      rememberVault(runtime)
      setNotice('')
    } catch (error) {
      if (error instanceof CopiedVaultError) {
        setPendingCopy({ path: error.path, originalPath: error.originalPath, name: vaultNameFromPath(error.path) })
      } else {
        setNotice(vaultMountFailureNotice(error, vaultNameFromPath(requested)))
      }
    } finally {
      setBusyCount((count) => count - 1)
    }
  }, [apiFor, mountWithTrust, primaryPath, readLatest, rememberVault, staleFolders])

  // The first wanted vault whose remembered folder access went stale asks to be picked again. Derived
  // from the same facts the reconcile reads (not set from its effect), so it also goes away by itself
  // once the folder is picked and mounted.
  const staleNotice = staleFolderNotice({ ready: Boolean(session) && desired !== null && primaryReady && Boolean(primaryVaultId), wanted, mountedIds: runtimes.runtimes, vaultRegistry, staleFolders })
  const [dismissedStaleNotice, setDismissedStaleNotice] = useState('')

  // Reconcile: mount what the window wants (once the primary is ready), unmount what it no longer wants.
  useEffect(() => {
    if (!session || desired === null || !primaryReady || !primaryVaultId) return
    for (const vaultId of wanted) {
      if (runtimes.runtimes.has(vaultId) || failedRef.current.has(vaultId)) continue
      const path = vaultRegistry[vaultId]?.path
      failedRef.current.add(vaultId)
      if (!path) continue
      // Its access went stale: the picker notice below (derived, not set here) asks to pick it again.
      if (staleFolders.some((stale) => sameVaultRoot(stale, path))) continue
      void (async () => {
        const pending = mountWithTrust(path)
        let runtime: Awaited<typeof pending>
        try {
          runtime = await pending
        } catch (error: unknown) {
          if (!isMounted.current) return
          setNotice(vaultMountFailureNotice(error, vaultRegistry[vaultId]?.name || vaultNameFromPath(path)))
          return
        }
        failedRef.current.delete(runtime.vaultId)
      })()
    }
    for (const vaultId of runtimes.runtimes.keys()) {
      if (vaultId !== primaryVaultId && !wanted.includes(vaultId)) void session.unmount(vaultId)
    }
  }, [desired, mountWithTrust, primaryReady, primaryVaultId, runtimes, session, staleFolders, vaultRegistry, wanted])

  // A pending action (open a row / create an object in a vault that was brought forward)
  // runs once that vault is the ready primary.
  useEffect(() => {
    const pending = pendingAction.get()
    if (!pending || !primaryReady || pending.vaultId !== primaryVaultId) return
    pendingAction.set(null)
    pending.run()
  }, [pendingAction, primaryReady, primaryVaultId])

  const makePrimaryWith = useCallback(async (vaultId: string, then: (() => void) | null) => {
    const target = runtimes.runtimes.get(vaultId)
    if (!target || vaultId === primaryVaultId) return
    // Keep the target wanted until it is the primary (so it is not unmounted mid-switch),
    // and want the current primary: it stays mounted beside the vault brought forward.
    const previous = primaryVaultId
    setDesired((current) => {
      const list = current ?? []
      return [...list.filter((id) => id !== previous), previous]
    })
    pendingAction.set(then ? { vaultId, run: then } : null)
    // Straight to the id the vault is mounted (and indexed) under: no path-id detour (READ-5).
    const { done, refusal } = await openVaultPathAction(readLatest().navActions, target.path, { knownVaultId: target.vaultId })
    if (!done) {
      pendingAction.set(null)
      // A failure other than a refusal already notified once (UI-4).
      if (refusal) setNotice(refusal)
    }
  }, [pendingAction, primaryVaultId, readLatest, runtimes])

  const openInVault = useCallback((vaultId: string, request: OpenInVaultRequest) => {
    if (!vaultId || vaultId === primaryVaultId) {
      openObjectAction(readLatest().navActions, { ...request, vaultId: primaryVaultId })
      return
    }
    if (!runtimes.runtimes.has(vaultId)) {
      setNotice('That vault is no longer mounted.')
      return
    }
    void makePrimaryWith(vaultId, () => openObjectAction(readLatest().navActions, { ...request, vaultId }))
  }, [makePrimaryWith, primaryVaultId, readLatest, runtimes])

  const setVaultFilter = useCallback((listId: string, vaultId: string) => {
    setVaultFilters((current) => ({ ...current, [listId]: vaultId }))
  }, [])
  // Filters of vaults still mounted (while several are), stable until one changes.
  const activeVaultFilters = useMemo(() => {
    if (runtimes.runtimes.size < 2) return {}
    return Object.fromEntries(Object.entries(vaultFilters).filter(([, vaultId]) => vaultId && runtimes.runtimes.has(vaultId)))
  }, [runtimes, vaultFilters])

  const createInVault = useCallback((vaultId: string, action: AppAction) => {
    // Read at run time: after a switch, `latest` holds the deps of the vault brought forward.
    const create = () => { void readLatest().runAppAction(action) }
    if (!vaultId || vaultId === primaryVaultId) {
      create()
      return
    }
    if (!runtimes.runtimes.has(vaultId)) {
      setNotice('That vault is no longer mounted.')
      return
    }
    void makePrimaryWith(vaultId, create)
  }, [makePrimaryWith, primaryVaultId, readLatest, runtimes])

  const mounted = useMemo<MountedVaultEntry[]>(() => [...runtimes.runtimes.values()].map((runtime) => {
    const name = nameFor(runtime.vaultId, runtime.path)
    return {
      vaultId: runtime.vaultId,
      name,
      path: runtime.path,
      primary: runtime.vaultId === primaryVaultId,
      // The primary is not ready until its boot has awaited `vault:watch`: main only lists a vault's
      // conflicts (and takes any other vault IPC) for a window that mounted it, and that mount lands at
      // the end of the watch, after the vault-open repair and snapshot.
      status: runtime.vaultId === primaryVaultId && !primaryReady ? 'booting' : runtime.status ?? 'ready',
      badge: vaultBadgeFor(runtime.vaultId, name),
      errors: (runtime.errors ?? []).map((error) => error.message),
    }
  }), [nameFor, primaryReady, primaryVaultId, runtimes])

  const known = useMemo<KnownVaultEntry[]>(() => Object.values(vaultRegistry)
    .filter((vault) => vault.path && !runtimes.runtimes.has(vault.id) && !mounted.some((entry) => sameVaultRoot(entry.path, vault.path)))
    .sort((left, right) => compareCodePoints(right.lastOpenedAt ?? '', left.lastOpenedAt ?? '') || compareText(left.name, right.name))
    .map((vault) => ({
      vaultId: vault.id,
      name: vault.name || vaultNameFromPath(vault.path),
      path: vault.path,
      ...(staleFolders.some((stale) => sameVaultRoot(stale, vault.path)) ? { needsRepick: true } : {}),
    })), [mounted, runtimes, staleFolders, vaultRegistry])

  const rowScope = useMemo(() => createVaultRowScope({
    vaults: mounted.filter((entry) => entry.primary || runtimeServed(runtimes.runtimes.get(entry.vaultId))).map((entry) => ({ vaultId: entry.vaultId, name: entry.name })),
    primaryVaultId,
    openInVault,
  }), [mounted, openInVault, primaryVaultId, runtimes])

  const api = apiFor()
  return {
    mounted,
    known,
    canChooseFolder: Boolean(session) && typeof api?.pickVaultFolder === 'function',
    busy: busyCount > 0,
    notice: notice || (staleNotice === dismissedStaleNotice ? '' : staleNotice),
    // A mount's copy first (the user just asked for it), else the primary's.
    pendingCopy: pendingCopy ?? primaryCopy,
    notePrimaryCopy: setPrimaryCopy,
    rowScope,
    mountPath: runMount,
    async chooseAndMount() {
      const path = await apiFor()?.pickVaultFolder?.().catch((error: unknown) => {
        setNotice(errorMessageOr(error, 'Unable to choose a folder.'))
        return null
      })
      if (path) await runMount(path)
    },
    async confirmCopy() {
      const copy = pendingCopy
      if (copy) {
        setPendingCopy(null)
        await runMount(copy.path, { newIdentityForCopy: true })
        return
      }
      if (!primaryCopy) return
      setBusyCount((count) => count + 1)
      try {
        await givePrimaryOwnIdentityAction(readLatest().navActions)
      } finally {
        setBusyCount((count) => count - 1)
      }
    },
    dismissCopy: () => {
      if (pendingCopy) setPendingCopy(null)
      else setPrimaryCopy(null)
    },
    dismissNotice: () => {
      setNotice('')
      setDismissedStaleNotice(staleNotice)
    },
    async unmount(vaultId) {
      if (!session || vaultId === primaryVaultId) return
      failedRef.current.delete(vaultId)
      setDesired((current) => (current ?? []).filter((id) => id !== vaultId))
      await session.unmount(vaultId)
    },
    makePrimary: (vaultId) => makePrimaryWith(vaultId, null),
    openInVault,
    createInVault,
    vaultFilters: activeVaultFilters,
    // A filter naming a vault that is no longer mounted reads as "all vaults".
    vaultFilterFor: (listId) => activeVaultFilters[listId] ?? '',
    setVaultFilter,
    runtime: (vaultId) => runtimes.runtimes.get(vaultId) ?? null,
  }
}
