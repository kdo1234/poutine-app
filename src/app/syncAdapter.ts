import { platformApi } from '../platform/platformApi'
import type { HeldSyncDeletion, SyncConflictEntry, UnrelatedSyncHistory } from '../platform/syncConflictTypes'
import { errorMessageOr } from '../domain/errors'

export function pairedDeviceStore() {
  const api = platformApi()
  return {
    list: api?.listBluetoothPairedDevices?.bind(api) ?? window.poutine?.listBluetoothPairedDevices,
    clear: api?.clearBluetoothPairedDevices?.bind(api) ?? window.poutine?.clearBluetoothPairedDevices,
  }
}

export function deviceIdentityStore() {
  const api = platformApi()
  return {
    readAppSettings: api?.readAppSettings?.bind(api) ?? window.poutine?.readAppSettings,
    writeAppSettings: api?.writeAppSettings?.bind(api) ?? window.poutine?.writeAppSettings,
    writeAppSettingsEntries: api?.writeAppSettingsEntries?.bind(api) ?? window.poutine?.writeAppSettingsEntries,
    getDeviceInfo: api?.getBluetoothDeviceInfo?.bind(api),
    deviceIdentity: api?.deviceIdentity?.bind(api) ?? window.poutine?.deviceIdentity,
    getPublicKey: api?.getBluetoothDevicePublicKey?.bind(api)
      ?? (window.poutine as { getBluetoothDevicePublicKey?: () => Promise<{ publicKey: string; syncKeyAgreementPublicKey: string }> } | undefined)?.getBluetoothDevicePublicKey,
  }
}

export function syncConflictStore() {
  const api = platformApi()
  return {
    list: api?.listSyncConflicts?.bind(api),
    resolve: api?.resolveSyncConflict?.bind(api),
    resolveGroup: api?.resolveSyncConflictGroup?.bind(api),
    resolveHeldDeletion: api?.resolveHeldSyncDeletion?.bind(api),
    resolveUnrelatedHistory: api?.resolveUnrelatedSyncHistory?.bind(api),
    promote: api?.promoteSyncConflictCopy?.bind(api),
    discard: api?.discardSyncConflictCopy?.bind(api),
    subscribe: api?.onSyncConflictEvent?.bind(api),
  }
}

/** A vault whose conflict inbox the Sync UI shows: the window's primary or a vault mounted beside it. */
export type SyncConflictVault = { vaultId: string; name: string; path: string }

/** One vault's conflict inbox as read (`error`: it could not be read; its conflicts, holds and questions are then empty). */
export type VaultConflictInbox = { vault: SyncConflictVault; conflicts: SyncConflictEntry[]; heldDeletions: HeldSyncDeletion[]; unrelatedHistories: UnrelatedSyncHistory[]; error: string }

/**
 * Every mounted vault's conflict inbox: each vault is listed with its own `root` (the
 * platform routes the call to that vault's inbox), and one vault that cannot be read does
 * not hide another's conflicts. Empty when the host has no conflict inbox.
 */
export async function listMountedVaultConflicts(vaults: readonly SyncConflictVault[]): Promise<VaultConflictInbox[]> {
  const list = syncConflictStore().list
  if (!list) return []
  return Promise.all(vaults.filter((vault) => vault.path).map(async (vault): Promise<VaultConflictInbox> => {
    try {
      const result = await list({ root: vault.path })
      return { vault, conflicts: result.conflicts ?? [], heldDeletions: result.heldDeletions, unrelatedHistories: result.unrelatedHistories ?? [], error: '' }
    } catch (error) {
      return { vault, conflicts: [], heldDeletions: [], unrelatedHistories: [], error: errorMessageOr(error, 'Unable to load sync conflicts.') }
    }
  }))
}
