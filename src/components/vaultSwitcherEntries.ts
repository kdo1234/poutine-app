import { vaultRecordDisplayName, type VaultRecord } from '../platform/vaultIdentity'
import { compareText } from '../domain/appLocale'

export type VaultSwitcherEntry = { id: string; name: string; path: string; current: boolean }

/** Known vaults, most recently opened first (never-opened last, by name). Pure. */
export function vaultSwitcherEntries(registry: Record<string, VaultRecord>, currentVaultId: string): VaultSwitcherEntry[] {
  return Object.values(registry)
    .filter((vault) => vault.path)
    .map((vault) => ({ vault, opened: vault.lastOpenedAt ? Date.parse(vault.lastOpenedAt) : Number.NaN }))
    .sort((left, right) => {
      const l = Number.isNaN(left.opened) ? -Infinity : left.opened
      const r = Number.isNaN(right.opened) ? -Infinity : right.opened
      return r - l || compareText(vaultRecordDisplayName(left.vault), vaultRecordDisplayName(right.vault))
    })
    .map(({ vault }) => ({ id: vault.id, name: vaultRecordDisplayName(vault), path: vault.path, current: vault.id === currentVaultId }))
}
