import { createElement } from 'react'
import { stableHash } from '../domain/vaultPathIdentity'
import type { ReadModelListAvailability } from './readModelListRows'
import type { DockListItem, DockListItemKind, DockListMetaItem, WorkspaceOpenMode } from './types'

/**
 * Merged-list row scoping (multi-vault M2, docs/multi-vault-session-design.md).
 *
 * Rows from the session read model carry their owning `vaultId` (absent =
 * the primary). While more than one vault is mounted every list/search row
 * gets a vault badge meta item, and a row from another vault opens through
 * `openInVault` (object panels are primary-scoped) and opts out of the row
 * actions that would act on the primary vault (context menu, selection,
 * swipe, drag) via `foreignVault`.
 */

export type VaultBadge = { vaultId: string; name: string; initial: string; colorIndex: number }

const vaultBadgeColorCount = 6

export function vaultBadgeFor(vaultId: string, name: string): VaultBadge {
  const label = name.trim() || vaultId
  const initial = (label.replace(/^vault_/u, '').match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
  const colorIndex = (Number.parseInt(stableHash(vaultId), 36) % vaultBadgeColorCount) + 1
  return { vaultId, name: label, initial, colorIndex }
}

function vaultBadgeMetaItem(badge: VaultBadge): DockListMetaItem {
  return {
    id: 'vault',
    label: badge.name,
    icon: createElement('span', { className: 'vault-badge-dot', 'data-vault-color': badge.colorIndex, 'aria-hidden': true }, badge.initial),
    className: 'preview-vault-badge',
    ariaLabel: `Vault: ${badge.name}`,
  }
}

export type OpenInVaultRequest = { kind: DockListItemKind; id: string; mode?: WorkspaceOpenMode }

export type VaultRowScope = {
  /** More than one vault is mounted: rows are badged. */
  multi: boolean
  scopeItem: (vaultId: string | undefined, item: DockListItem) => DockListItem
}

export const singleVaultRowScope: VaultRowScope = { multi: false, scopeItem: (_vaultId, item) => item }

export function createVaultRowScope(input: {
  vaults: ReadonlyArray<{ vaultId: string; name: string }>
  primaryVaultId: string
  openInVault: (vaultId: string, request: OpenInVaultRequest) => void
}): VaultRowScope {
  if (input.vaults.length < 2) return singleVaultRowScope
  const badges = new Map(input.vaults.map((vault) => [vault.vaultId, vaultBadgeFor(vault.vaultId, vault.name)]))
  return {
    multi: true,
    scopeItem(vaultId, item) {
      const owner = vaultId || input.primaryVaultId
      const badge = badges.get(owner) ?? vaultBadgeFor(owner, owner)
      const scoped: DockListItem = { ...item, vaultId: owner, metaItems: [...(item.metaItems ?? []), vaultBadgeMetaItem(badge)] }
      if (owner === input.primaryVaultId || !item.kind) return scoped
      const kind = item.kind
      return {
        ...scoped,
        selected: false,
        foreignVault: true,
        onClick: () => input.openInVault(owner, { kind, id: item.id }),
        onOpenWithMode: (mode) => input.openInVault(owner, { kind, id: item.id, mode }),
      }
    },
  }
}

/** Adds the owning vault's name to merged rows (palette, M2) — only while more than one vault is mounted. */
export function withVaultLabels<Row extends { vaultId?: string }>(rows: Row[], vaults: ReadonlyArray<{ vaultId: string; name: string }>): Array<Row & { vaultName?: string }> {
  if (vaults.length < 2) return rows
  const names = new Map(vaults.map((vault) => [vault.vaultId, vault.name]))
  return rows.map((row) => (row.vaultId && names.has(row.vaultId) ? { ...row, vaultName: names.get(row.vaultId) } : row))
}

/**
 * Labels palette rows and keeps the read's availability on the array, so the shell
 * can pass one value without growing (APP-1). The copy is never the read-model cache.
 */
export function labelCommandPaletteRead<Row extends { vaultId?: string }>(
  read: { rows: readonly Row[]; availability: ReadModelListAvailability },
  vaults: ReadonlyArray<{ vaultId: string; name: string }>,
): Array<Row & { vaultName?: string }> & { availability: ReadModelListAvailability } {
  return Object.assign(withVaultLabels([...read.rows], vaults), { availability: read.availability })
}
