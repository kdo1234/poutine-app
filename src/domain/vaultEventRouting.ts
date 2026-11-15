/**
 * Vault identity for events (multi-vault runtime, docs/multi-vault-session-design.md).
 *
 * Every vault event (file watcher, LAN/remote sync, index change) is routed to
 * the mounted vault it belongs to by its durable vault id first and its
 * canonical root second — never by a raw path string comparison, which broke
 * on trailing separators, `C:\` vs `C:/` and drive-letter case (A17).
 */

import { slashPath } from './vaultPathIdentity'

export type VaultPathFlavor = 'posix' | 'win32'

const windowsDrivePath = /^[a-zA-Z]:[\\/]/u

function flavorFor(path: string, flavor?: VaultPathFlavor): VaultPathFlavor {
  return flavor ?? (windowsDrivePath.test(path) ? 'win32' : 'posix')
}

/**
 * Lexical canonical form of a vault root: separators unified to `/`, duplicate
 * separators, `.` and `..` segments collapsed, the trailing separator dropped,
 * and (Windows) the drive letter upper-cased. POSIX case is kept — case-sensitive
 * APFS/ext4 volumes exist. The Electron main process additionally resolves
 * symlinks on disk (electron/canonicalVaultRoot.ts).
 */
export function canonicalVaultRoot(path: string, flavor?: VaultPathFlavor): string {
  const trimmed = path.trim()
  if (!trimmed) return ''
  const kind = flavorFor(trimmed, flavor)
  const unified = kind === 'win32' ? slashPath(trimmed) : trimmed
  const drive = kind === 'win32' && /^[a-zA-Z]:/u.test(unified) ? `${unified.charAt(0).toUpperCase()}:` : ''
  const rest = drive ? unified.slice(2) : unified
  const absolute = rest.startsWith('/')
  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..' && segments.length > 0 && segments[segments.length - 1] !== '..') {
      segments.pop()
      continue
    }
    if (segment === '..' && absolute) continue
    segments.push(segment)
  }
  const body = segments.join('/')
  if (absolute) return `${drive}/${body}`
  return drive ? `${drive}${body}` : body
}

export function sameVaultRoot(left: string, right: string, flavor?: VaultPathFlavor): boolean {
  const a = canonicalVaultRoot(left, flavor)
  return a !== '' && a === canonicalVaultRoot(right, flavor)
}

/** Where an event says it comes from. Either part may be absent (untagged native bridges). */
export type VaultEventTarget = { vaultId?: string; root?: string }
export type MountedVaultIdentity = { vaultId: string; path: string }

/** Per-vault sync registration (desktop: the LAN helper repo set; iOS: the LAN plugin repo set). */
export type MountedVaultSyncRegistry = {
  register: (vault: MountedVaultIdentity) => Promise<void> | void
  unregister: (vault: MountedVaultIdentity) => Promise<void> | void
}

/**
 * The mounted vault an event belongs to, or null when it belongs to none.
 * `vaults` is the session's mounted set, primary first.
 *
 * 1. id + root both match (a copied vault can share its id with the original);
 * 2. the id matches exactly one mounted vault;
 * 3. the canonical root matches (the window still holds a pre-stamp fallback id);
 * 4. untagged events come from single-vault native bridges → the primary vault.
 */
export function routeVaultEvent(target: VaultEventTarget, vaults: readonly MountedVaultIdentity[]): string | null {
  const vaultId = target.vaultId?.trim() || ''
  const root = target.root ? canonicalVaultRoot(target.root) : ''
  if (!vaultId && !root) return vaults[0]?.vaultId ?? null
  if (vaultId && root) {
    const exact = vaults.find((vault) => vault.vaultId === vaultId && canonicalVaultRoot(vault.path) === root)
    if (exact) return exact.vaultId
  }
  if (vaultId) {
    const byId = vaults.filter((vault) => vault.vaultId === vaultId)
    const [onlyById] = byId
    if (byId.length === 1 && onlyById && !root) return onlyById.vaultId
    if (byId.length === 1 && onlyById && !vaults.some((vault) => vault !== onlyById && canonicalVaultRoot(vault.path) === root)) return onlyById.vaultId
  }
  if (root) {
    const byRoot = vaults.find((vault) => canonicalVaultRoot(vault.path) === root)
    if (byRoot) return byRoot.vaultId
  }
  return null
}

/**
 * Whether an event targets `vault`. `mountedVaults` is the session's whole mounted
 * set, primary first (defaults to just `vault`, i.e. a one-vault session).
 */
export function vaultEventTargetsVault(
  target: VaultEventTarget,
  vault: MountedVaultIdentity,
  mountedVaults: readonly MountedVaultIdentity[] = [vault],
): boolean {
  const vaults = mountedVaults.some((entry) => entry === vault) ? mountedVaults : [...mountedVaults, vault]
  if (routeVaultEvent(target, vaults) !== vault.vaultId) return false
  // Two mounted entries can share an id only for a copied vault; the root decides.
  const twins = vaults.filter((entry) => entry !== vault && entry.vaultId === vault.vaultId)
  if (twins.length === 0 || !target.root) return true
  return sameVaultRoot(target.root, vault.path)
}
