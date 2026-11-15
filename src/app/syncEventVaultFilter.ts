import type { SyncEvent } from './syncBridge'
import { vaultEventTargetsVault, type MountedVaultIdentity } from '../domain/vaultEventRouting'

/**
 * Whether a LAN/remote sync event is for `vault`. Events are routed by the
 * vault id the helper tags them with, then by canonical repo root
 * (src/domain/vaultEventRouting.ts). Untagged events come from single-vault
 * bridges (older helpers) and belong to the session's primary vault.
 * `mountedVaults` is the session's whole mounted set, primary first.
 */
export function syncEventTargetsVault(
  event: Pick<SyncEvent, 'repoPath' | 'vaultId'>,
  vault: { vaultPath: string; vaultId?: string },
  mountedVaults?: readonly MountedVaultIdentity[],
) {
  const self = mountedVaults?.find((entry) => entry.vaultId === (vault.vaultId ?? '') && entry.path === vault.vaultPath)
    ?? { vaultId: vault.vaultId ?? '', path: vault.vaultPath }
  return vaultEventTargetsVault({ vaultId: event.vaultId, root: event.repoPath }, self, mountedVaults ?? [self])
}
