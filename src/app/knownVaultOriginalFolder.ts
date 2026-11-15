import { sameVaultRoot } from '../domain/vaultEventRouting'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { loadVaultSettings } from '../services/vaultSettings'
import { normalizeAppSettingsWithVaultIdentity } from '../platform/vaultIdentity'
import { logRuntimeError } from '../services/logger'

/**
 * Copied-vault detection for the mounted-vault session (M2): the folder the
 * vault registry knows for `vaultId`, when it is not `path` and still carries
 * that id on disk — `path` is then a copy. A registered folder that no longer
 * carries the id (moved, deleted, re-identified) is not an original. On the desktop the
 * device index answers too: it refuses a second folder for a vault it already indexes from
 * a folder that still carries the id (`src/services/deviceIndex/indexWriter.ts`).
 * `askIndex: false`: the registry alone (the primary vault's boot learns the index's refusal
 * from its own `vaultReady`, and asking first would open the vault in the owner before the
 * boot does).
 */
export async function knownVaultOriginalFolder(vaultId: string, path: string, apiFor: () => PlatformApi | null = platformApi, options: { askIndex?: boolean } = {}): Promise<string | null> {
  const api = apiFor()
  const indexed = options.askIndex === false ? null : await api?.indexedCopyOriginal?.(vaultId, path).catch((error: unknown) => { logRuntimeError('index.copy_original_read_failed', error); return null })
  if (indexed && !sameVaultRoot(indexed, path)) return indexed
  const settings = await api?.readAppSettings?.().catch((error: unknown) => { logRuntimeError('settings.vault_registry_read_failed', error); return null })
  if (!settings) return null
  const known = normalizeAppSettingsWithVaultIdentity(settings).vaults[vaultId]?.path
  if (!known || sameVaultRoot(known, path)) return null
  if (api?.trustKnownVault) {
    // Desktop: main reads the folder's own settings.yaml (and trusts it only when the id matches).
    const trust = await api.trustKnownVault(known).catch((error: unknown) => { logRuntimeError('vault.trust_known_read_failed', error); return null })
    return trust ? known : null
  }
  const onDisk = await loadVaultSettings(known).catch((error: unknown) => { logRuntimeError('vault.settings_read_failed', error); return null })
  return onDisk?.vaultId === vaultId ? known : null
}
