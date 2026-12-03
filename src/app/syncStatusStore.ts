import { createChangeSignal } from '../domain/externalStore'
import { useEffect, useSyncExternalStore } from 'react'
import { mapEntriesChange, queueAppSettingsEntries } from '../services/appSettingsPatch'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { sameVaultRoot } from '../domain/vaultEventRouting'
import { formatRelative } from '../domain/appLocale'
import type { SyncErrorClass } from '../platform/nativeContracts.generated'
import { isTransientSyncFailure } from './syncErrors'
import { readSetting } from '../domain/settings/readSetting'
import { lanDeviceIdentityStore, subscribeLanSyncEvents } from './lanSyncAdapter'
import { isRemoteRelaySyncEvent } from './syncEventOrigin'
import { nowDate, nowMs } from '../domain/dateKeys'
import { lanTrustStoreClearedErrorCode } from '../domain/appNotices'
import { loadVaultSettings, vaultSettingsKeyFor } from '../services/vaultSettings'
import { isVaultWatchReady, subscribeVaultWatchReady } from './vaultWatchReady'
import { logRuntimeError } from '../services/logger'

/**
 * Persistent, device-local sync status per vault — the data behind the
 * app-chrome SyncStatusIndicator and the Remote Sync section's "last remote
 * sync" line (sync-git #26: status used to live in component state and was
 * lost on remount/restart). One record per sync PATH:
 * - `lan`: LAN (and Bluetooth) syncs with paired devices;
 * - `remote`: remote git relay rounds.
 * Stored in app settings under `syncStatusByVault` keyed by the vault's key
 * (`vaultSettingsKeyFor`: its stamped vaultId), never its path: an iOS app update moves
 * the vault's folder, and a desktop vault folder can be moved or renamed.
 * Transient connectivity failures (peer not up yet) are not recorded as
 * errors — they retry on their own and are already in the event log.
 */
export type SyncPath = 'lan' | 'remote'

export type SyncPathStatus = {
  lastSuccessAt?: string
  /** Peer name of the last successful LAN sync. */
  peer?: string
  lastError?: string
  lastErrorAt?: string
}

export type VaultSyncStatus = Partial<Record<SyncPath, SyncPathStatus>>

type SyncStatusEvent = {
  kind?: string
  status?: string
  message?: string
  errorClass?: SyncErrorClass
  errorCode?: string
  direction?: unknown
  device?: { id?: string; name?: string }
  /** The vault repo a repo-scoped event belongs to (per-vault helper contexts, M1). */
  repoPath?: string
}

const settingsKey = 'syncStatusByVault'

/** Peer not up yet / connection dropped: retried on its own, not a status error. */
function isTransientFailure(event: SyncStatusEvent) {
  return isTransientSyncFailure(event)
}

function succeeded(current: SyncPathStatus | undefined, at: string, peer?: string): SyncPathStatus {
  return { lastSuccessAt: at, ...(peer ? { peer } : current?.peer ? { peer: current.peer } : {}) }
}

function failed(current: SyncPathStatus | undefined, at: string, message: string): SyncPathStatus {
  return { ...current, lastError: message, lastErrorAt: at }
}

/** Fold one helper sync event into a vault's persistent status. Pure. */
export function applySyncStatusEvent(status: VaultSyncStatus, event: SyncStatusEvent, at: string): VaultSyncStatus {
  const message = event.message?.trim() ?? ''
  if (isRemoteRelaySyncEvent(event)) {
    if (event.kind === 'remote_sync_status') {
      if (event.status === 'error' || event.status === 'conflict') {
        return { ...status, remote: failed(status.remote, at, message || (event.status === 'conflict' ? 'Remote sync found conflicts.' : 'Remote sync failed.')) }
      }
      return { ...status, remote: succeeded(status.remote, at) }
    }
    if (event.kind === 'sync_complete' && event.status !== 'error' && event.status !== 'conflict') {
      return { ...status, remote: succeeded(status.remote, at) }
    }
    return status
  }
  if (event.kind === 'sync_complete') {
    if (event.status === 'error' || event.status === 'conflict') {
      if (event.status === 'error' && isTransientFailure(event)) return status
      return { ...status, lan: failed(status.lan, at, message || (event.status === 'conflict' ? 'Sync has unresolved conflicts.' : 'Sync failed.')) }
    }
    const peer = event.device?.name && event.device.name !== event.device.id ? event.device.name : undefined
    return { ...status, lan: succeeded(status.lan, at, peer) }
  }
  if (event.kind === 'error' && message && !isTransientFailure(event)) {
    return { ...status, lan: failed(status.lan, at, message) }
  }
  // The helper cleared pairings it could not read: the LAN line asks to pair again until a sync succeeds.
  if (event.kind === 'security_warning' && event.errorCode === lanTrustStoreClearedErrorCode && message) {
    return { ...status, lan: failed(status.lan, at, message) }
  }
  return status
}

export type SyncStatusSummary = {
  tone: 'none' | 'ok' | 'error'
  /** Short chrome label, e.g. "Synced 5 min ago" / "Sync error". */
  label: string
  /** One line per path, for the tooltip / detail. */
  lines: string[]
}

function pathHasOpenError(path?: SyncPathStatus) {
  if (!path?.lastError || !path.lastErrorAt) return false
  return !path.lastSuccessAt || Date.parse(path.lastErrorAt) >= Date.parse(path.lastSuccessAt)
}

function pathLine(name: string, path: SyncPathStatus | undefined, now: number) {
  if (!path) return null
  const parts: string[] = []
  if (path.lastSuccessAt) {
    parts.push(`last synced ${formatRelative(Date.parse(path.lastSuccessAt), now)}${path.peer ? ` with ${path.peer}` : ''}`)
  } else {
    parts.push('never synced')
  }
  if (pathHasOpenError(path)) parts.push(`failed ${formatRelative(Date.parse(path.lastErrorAt ?? ''), now)}: ${path.lastError}`)
  return `${name}: ${parts.join('; ')}`
}

/** Chrome summary for a vault's persistent sync status. Pure. */
export function syncStatusSummary(status: VaultSyncStatus, now = nowMs()): SyncStatusSummary {
  const lines = [pathLine('LAN', status.lan, now), pathLine('Remote', status.remote, now)].filter((line): line is string => Boolean(line))
  if (!lines.length) return { tone: 'none', label: '', lines }
  if (pathHasOpenError(status.lan) || pathHasOpenError(status.remote)) return { tone: 'error', label: 'Sync error', lines }
  const latest = [status.lan?.lastSuccessAt, status.remote?.lastSuccessAt]
    .map((value) => (value ? Date.parse(value) : Number.NaN))
    .filter((value) => !Number.isNaN(value))
  if (!latest.length) return { tone: 'none', label: '', lines }
  return { tone: 'ok', label: `Synced ${formatRelative(Math.max(...latest), now)}`, lines }
}

// ── Store ────────────────────────────────────────────────────────────────

/** Each shown vault's status, by its folder (sync events name the folder). */
let byVault: Record<string, VaultSyncStatus> = {}
/** The stored map, by vault key: every vault's, the ones this window does not show included. */
let byKey: Record<string, VaultSyncStatus> = {}
/** The map as this window last wrote or read it: a write sends only the vaults changed since (ST1). */
let persisted: Record<string, VaultSyncStatus> = {}
/** The key each shown folder's vault has, once read. A folder whose settings can't be read has none: its status is not stored. */
const keyByRoot = new Map<string, string>()
let activeVault = ''
/** Vaults mounted beside the open one whose status is shown (multi-vault M2), with holder counts. */
const trackedVaults = new Map<string, number>()
let started = false
let loaded: Promise<void> | null = null
const changes = createChangeSignal()

function notify() {
  changes.notify()
}

function loadPersisted() {
  loaded ??= (async () => {
    try {
      const settings = await lanDeviceIdentityStore().readAppSettings?.()
      const restored = readSetting(settings, 'syncStatusByVault') as Record<string, VaultSyncStatus>
      persisted = { ...restored, ...persisted }
      byKey = { ...restored, ...byKey }
      for (const [root, key] of keyByRoot) showStoredStatus(root, key)
      notify()
    } catch {
      // best-effort: no persisted status, so the indicator fills in as syncs happen
    }
  })()
  return loaded
}

function persist() {
  const change = mapEntriesChange(persisted, byKey)
  persisted = byKey
  queueAppSettingsEntries(settingsKey, change, lanDeviceIdentityStore())
}

/** The folder shows its vault's stored status, under what this window recorded since. */
function showStoredStatus(root: string, key: string) {
  const stored = byKey[key]
  if (stored) byVault = { ...byVault, [root]: { ...stored, ...byVault[root] } }
}

/**
 * Reads the key of the vault at `root` (its stamped vaultId) and stores the folder's status under
 * it; the first time, the vault's stored status shows there under what this window recorded
 * before. Read again on every recorded event: a key that changed under the folder (a vault
 * stamped on its first open, a vaultId adopted through LAN sync) takes its status along.
 */
async function resolveVaultKey(root: string) {
  // settings.yaml is a vault file. Main refuses it until this window's watch has mounted the folder (SEC-1).
  if (!isVaultWatchReady(root)) return
  let key: string
  try {
    key = vaultSettingsKeyFor(await loadVaultSettings(root), root)
  } catch (error) {
    logRuntimeError('sync_status.vault_key_unreadable', error)
    return
  }
  await loadPersisted()
  const previous = keyByRoot.get(root)
  keyByRoot.set(root, key)
  if (previous !== key) {
    if (previous && byKey[previous]) {
      const { [previous]: moved, ...rest } = byKey
      byKey = { ...rest, [key]: { ...moved, ...rest[key] } }
    }
    showStoredStatus(root, key)
  }
  if (byVault[root]) byKey = { ...byKey, [key]: byVault[root] }
  notify()
  persist()
}

/** The vault an event is recorded against: the open or mounted vault its repoPath names; untagged events go to the open vault. */
function eventVault(event: SyncStatusEvent) {
  const repoPath = typeof event.repoPath === 'string' ? event.repoPath : ''
  if (repoPath) {
    if (activeVault && sameVaultRoot(activeVault, repoPath)) return activeVault
    for (const vault of trackedVaults.keys()) if (sameVaultRoot(vault, repoPath)) return vault
    // Another window's vault (the helper serves every window's): not this window's status.
    return ''
  }
  return activeVault
}

/** Record an event for its vault (exported for tests and non-React callers). */
export function recordSyncStatusEvent(event: SyncStatusEvent, at = nowDate().toISOString()) {
  const vault = eventVault(event)
  if (!vault) return
  const current = byVault[vault] ?? {}
  const next = applySyncStatusEvent(current, event, at)
  if (next === current) return
  byVault = { ...byVault, [vault]: next }
  notify()
  void resolveVaultKey(vault)
}

function start() {
  if (started) return
  started = true
  void loadPersisted()
  subscribeLanSyncEvents((event) => recordSyncStatusEvent(event))
}

function subscribe(listener: () => void) {
  return changes.subscribe(listener)
}

const emptyStatus: VaultSyncStatus = {}

/** The recorded sync status of a vault right now, for callers outside React. */
export function vaultSyncStatusSnapshot(vaultPath: string): VaultSyncStatus {
  return byVault[vaultPath] ?? emptyStatus
}

/**
 * Persistent sync status of the open vault. Mounting it makes `vaultPath`
 * the vault that incoming sync events are recorded against (the helper syncs
 * the open vault).
 */
export function useVaultSyncStatus(vaultPath: string): VaultSyncStatus {
  const vault = vaultPath && vaultPath !== noVaultSelectedLabel ? vaultPath : ''
  useEffect(() => {
    start()
    if (activeVault !== vault) {
      activeVault = vault
      notify()
    }
    if (!vault) return undefined
    const read = () => { if (isVaultWatchReady(vault)) void resolveVaultKey(vault) }
    read()
    return subscribeVaultWatchReady(read)
  }, [vault])
  return useSyncExternalStore(subscribe, () => (vault ? byVault[vault] ?? emptyStatus : emptyStatus))
}

/**
 * Persistent sync status of a vault mounted beside the open one (multi-vault M2):
 * events tagged with its repo are recorded against it; it never becomes the
 * vault untagged events are attributed to.
 */
export function useMountedVaultSyncStatus(vaultPath: string): VaultSyncStatus {
  const vault = vaultPath && vaultPath !== noVaultSelectedLabel ? vaultPath : ''
  useEffect(() => {
    start()
    if (!vault) return undefined
    trackedVaults.set(vault, (trackedVaults.get(vault) ?? 0) + 1)
    const read = () => { if (isVaultWatchReady(vault)) void resolveVaultKey(vault) }
    read()
    const unsubscribe = subscribeVaultWatchReady(read)
    return () => {
      unsubscribe()
      const count = (trackedVaults.get(vault) ?? 1) - 1
      if (count > 0) trackedVaults.set(vault, count)
      else trackedVaults.delete(vault)
    }
  }, [vault])
  return useSyncExternalStore(subscribe, () => (vault ? byVault[vault] ?? emptyStatus : emptyStatus))
}

/** Test-only reset. */
export function resetSyncStatusStoreForTests() {
  byVault = {}
  byKey = {}
  persisted = {}
  keyByRoot.clear()
  activeVault = ''
  trackedVaults.clear()
  started = false
  loaded = null
  changes.clear()
}
