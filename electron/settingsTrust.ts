/**
 * Which app-settings keys a renderer `app:writeSettings` patch may change.
 *
 * Settings are renderer-writable, but some of them steer what main trusts:
 *   - `vaults` / `lastActiveVaultId` decide the selected vault root. A patch
 *     may re-key, rename or reorder existing registry entries, but may not add
 *     a path main has not trusted (VaultRootTrust) nor point the active vault
 *     at one. Main also re-checks trust whenever it reads the active root.
 *   - `customBackupFolderPath` is where main writes vault backups. Only the
 *     main-process folder chooser (`app:pickBackupFolder`) sets it.
 * Destinations that receive secrets (provider base URLs,
 * remote-sync URLs) stay renderer-editable: the secret is bound to the
 * destination it was approved for in main (electron/secretDestinations.ts),
 * so editing the setting alone sends nothing anywhere. A private-network
 * base URL still does not enter `connect-src` until main records it in
 * `approvedConnectOrigins` after the user allows it.
 */
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { resolveComparableRoot } from './vaultRelativePath'

type VaultRecordLike = { path?: unknown }

function recordPath(record: unknown): string {
  const path = record && typeof record === 'object' ? (record as VaultRecordLike).path : undefined
  return typeof path === 'string' && path.trim() ? resolveComparableRoot(path) : ''
}

function registryPaths(vaults: unknown): Set<string> {
  const paths = new Set<string>()
  if (!vaults || typeof vaults !== 'object' || Array.isArray(vaults)) return paths
  for (const record of Object.values(vaults as Record<string, unknown>)) {
    const path = recordPath(record)
    if (path) paths.add(path)
  }
  return paths
}

export type SettingsTrustContext = {
  /** Current (normalized) persisted settings. */
  current: { vaults?: unknown; customBackupFolderPath?: unknown; approvedConnectOrigins?: unknown; bluetoothDeviceIdentity?: unknown }
  /** Is this root trusted by main (VaultRootTrust or a verified known vault)? */
  isTrustedRoot: (root: string) => boolean
}

function originListText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).sort(compareCodePoints).join('\n')
}

function deviceIdOf(identity: unknown): string {
  const id = identity && typeof identity === 'object' ? (identity as { deviceId?: unknown }).deviceId : undefined
  return typeof id === 'string' ? id.trim() : ''
}

/** Why main refuses this renderer settings patch, or null when it may be written. */
export function untrustedSettingsPatchReason(patch: Record<string, unknown>, context: SettingsTrustContext): string | null {
  if (Object.prototype.hasOwnProperty.call(patch, 'customBackupFolderPath')) {
    const next = typeof patch.customBackupFolderPath === 'string' ? patch.customBackupFolderPath.trim() : ''
    const current = typeof context.current.customBackupFolderPath === 'string' ? context.current.customBackupFolderPath.trim() : ''
    if ((next ? resolveComparableRoot(next) : '') !== (current ? resolveComparableRoot(current) : '')) return 'The backup folder can only be changed with the backup folder chooser.'
  }
  // The sync device id is minted by main at boot and never changes (STORE-3, SEC-1).
  if (Object.prototype.hasOwnProperty.call(patch, 'bluetoothDeviceIdentity')) {
    const currentId = deviceIdOf(context.current.bluetoothDeviceIdentity)
    if (currentId && deviceIdOf(patch.bluetoothDeviceIdentity) !== currentId) return "The device id can't be changed."
  }
  const knownPaths = registryPaths(context.current.vaults)
  const pathAllowed = (path: string) => knownPaths.has(path) || context.isTrustedRoot(path)
  if (Object.prototype.hasOwnProperty.call(patch, 'vaults')) {
    for (const path of registryPaths(patch.vaults)) {
      if (!pathAllowed(path)) return 'Vaults can only be added with the vault chooser.'
    }
  }
  // connect-src hosts are main-owned. A renderer patch must not append one (SEC-1).
  if (Object.prototype.hasOwnProperty.call(patch, 'approvedConnectOrigins')
    && originListText(patch.approvedConnectOrigins) !== originListText(context.current.approvedConnectOrigins)) {
    return 'Network hosts can only be allowed from the approval prompt.'
  }
  if (typeof patch.lastActiveVaultId === 'string' && patch.lastActiveVaultId) {
    const registry = (patch.vaults ?? context.current.vaults) as Record<string, unknown> | undefined
    const path = recordPath(registry?.[patch.lastActiveVaultId])
    if (path && !context.isTrustedRoot(path)) return 'The active vault can only be switched to a vault this app trusts.'
  }
  return null
}
