import { platformApi } from '../platform/platformApi'
import type { MountedVaultSyncRegistry } from '../domain/vaultEventRouting'

/**
 * Registers every vault the mounted-vault session mounts with the platform's LAN
 * sync, so each gets its own sync context: desktop → the Mac helper (add_repo /
 * remove_repo via Electron main), iOS → the LAN plugin's per-vault engines.
 * Undefined where the platform syncs a single vault only.
 */
export function platformMountedVaultSyncRegistry(): MountedVaultSyncRegistry | undefined {
  const api = platformApi()
  if (!api?.lanSyncMountRepo || !api.lanSyncUnmountRepo) return undefined
  return {
    register: async (vault) => { await api.lanSyncMountRepo?.(vault.path) },
    unregister: async (vault) => { await api.lanSyncUnmountRepo?.(vault.path) },
  }
}
