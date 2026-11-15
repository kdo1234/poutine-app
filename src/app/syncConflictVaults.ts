import { useMemo, useSyncExternalStore } from 'react'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { vaultNameFromPath } from '../domain/vaultPathIdentity'
import { useOptionalMountedVaults } from './contexts/MountedVaultsContext'
import type { MountedVaultEntry } from './useMountedVaultsController'
import type { SyncConflictVault } from './syncAdapter'
import { isVaultWatchReady, subscribeVaultWatchReady } from './vaultWatchReady'
import { decodeJsonOrThrow, isArrayOf, isShape, isString } from '../domain/jsonDecode'

/**
 * The vaults whose conflict inboxes the window shows (multi-vault runtime): every vault
 * the window mounted and opened, primary first; outside an app shell (no mounted-vault
 * controller) just the open vault at `vaultPath`. A vault still booting is not asked until
 * its folder watch has returned: main refuses the call before that (IN13). The device
 * index catching up is not that gate — workspaceReady waits for it, and the inbox is
 * readable as soon as the watch mounts the vault.
 */
export function syncConflictVaults(mounted: readonly MountedVaultEntry[] | null | undefined, vaultPath: string, watchReady = false): SyncConflictVault[] {
  if (mounted) {
    return mounted
      .filter((vault) => vault.status === 'ready' || (watchReady && vault.path === vaultPath))
      .map((vault) => ({ vaultId: vault.vaultId, name: vault.name, path: vault.path }))
  }
  if (!vaultPath || vaultPath === noVaultSelectedLabel) return []
  return [{ vaultId: '', name: vaultNameFromPath(vaultPath), path: vaultPath }]
}

/** {@link syncConflictVaults} for this window (stable while the mounted set and watch gate are unchanged). */
export function useSyncConflictVaults(vaultPath: string): SyncConflictVault[] {
  const mounted = useOptionalMountedVaults()?.mounted
  const watchReady = useSyncExternalStore(subscribeVaultWatchReady, () => isVaultWatchReady(vaultPath), () => false)
  const key = JSON.stringify(syncConflictVaults(mounted, vaultPath, watchReady))
  return useMemo(() => decodeJsonOrThrow(key, isArrayOf(isShape<SyncConflictVault>({ vaultId: isString, name: isString, path: isString }))), [key])
}
