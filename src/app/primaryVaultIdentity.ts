import { sameVaultRoot } from '../domain/vaultEventRouting'
import { CopiedVaultError, vaultNameFromPath } from '../domain/vaultPathIdentity'
import { ensureInboxProject } from '../services/vault'
import { ensureVaultIdentity } from '../services/vaultIdentityService'
import type { VaultSettings } from '../services/vaultSettings'
import { knownVaultOriginalFolder } from './knownVaultOriginalFolder'
import { vaultRecordForPath, type VaultRecord } from '../platform/vaultIdentity'
import { logRuntimeError } from '../services/logger'

/**
 * The primary vault's identity at boot (multi-vault M2): an unstamped vault gets its durable id
 * (`ensureVaultIdentity`), and a folder that carries the id of another known folder that still
 * carries it is a copy — the same detection a mount makes (`knownVaultOriginalFolder`: the vault
 * registry's folder for the id here; the device index's refusal arrives with the boot's
 * `vaultReady`, `vault-root-conflict`). A copy's id is never adopted: the window stays on the folder's path-derived id, its reads refused with the
 * `CopiedVaultError`, until the user gives the copy its own identity (`giveVaultNewIdentity`),
 * the same confirmation a mounted copy gets (`MountedVaultsNotice`).
 */
export type PrimaryVaultIdentity = { settings: VaultSettings; copy: CopiedVaultError | null }

/**
 * `opened`: the folder's platform open. Desktop `vault:watch` resolves once the window has
 * mounted the vault; the repair continues on the queue. iOS resolves once mounted. The stamp
 * waits for that open, so settings.yaml is not read before the window has mounted the folder (SEC-1).
 */
export async function resolvePrimaryVaultIdentity(
  root: string,
  options: { opened?: Promise<unknown>; originalFolderFor?: (vaultId: string, path: string) => Promise<string | null> } = {},
): Promise<PrimaryVaultIdentity> {
  // best-effort: the folder open reports its own failure and identity still resolves
  if (options.opened) {
    try {
      await options.opened
    } catch {
      // best-effort: the open reports its own failure and the stamp still reads what it can
    }
  }
  const settings = await ensureVaultIdentity(root)
  if (!settings.vaultId) return { settings, copy: null }
  const originalFolderFor = options.originalFolderFor ?? ((vaultId: string, path: string) => knownVaultOriginalFolder(vaultId, path, undefined, { askIndex: false }))
  const original = await originalFolderFor(settings.vaultId, root).catch((error: unknown) => { logRuntimeError('vault.original_folder_read_failed', error); return null })
  if (original && !sameVaultRoot(original, root)) return { settings, copy: new CopiedVaultError(root, original, settings.vaultId, false) }
  await bootstrapInboxProject(root)
  return { settings, copy: null }
}

/**
 * A vault's Inbox project (Quick Entry's, Send to Inbox's and a share's default project), made
 * at boot only when the file is absent (create-only, never a rewrite: STORE-4, FR36). No owner
 * backfill here: a start writes nothing to a vault that has its Inbox. An unreadable Inbox file
 * is left alone and reported by the vault's read errors (READ-2).
 */
async function bootstrapInboxProject(root: string) {
  await ensureInboxProject(root).catch((error: unknown) => { logRuntimeError('vault.inbox_project_failed', error) })
}

/** What the copied-vault confirmation shows for a primary copy (`PendingCopiedVault`). */
export function pendingPrimaryCopy(copy: CopiedVaultError) {
  return { path: copy.path, originalPath: copy.originalPath, name: vaultNameFromPath(copy.path), primary: true as const }
}

/**
 * The vault registry while the primary is a copy: the copy is listed under its path-derived id,
 * and the original's record (the copy's id) keeps the original's folder — an earlier boot that
 * adopted the copy's id may have pointed it at the copy.
 */
export function registryForPrimaryCopy(registry: Record<string, VaultRecord>, copy: CopiedVaultError): Record<string, VaultRecord> {
  const fallback = vaultRecordForPath(copy.path)
  const original = registry[copy.vaultId]
  const next: Record<string, VaultRecord> = { ...registry, [fallback.id]: { ...(registry[fallback.id] ?? {}), ...fallback } }
  if (original && sameVaultRoot(original.path, copy.path)) next[copy.vaultId] = { ...original, path: copy.originalPath }
  return next
}
