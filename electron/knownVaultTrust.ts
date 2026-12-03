import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveComparableRoot } from './vaultRelativePath'
import { normalizeAppSettingsWithVaultIdentity, type VaultRecord } from '../src/platform/vaultIdentity'
import { errnoCode } from '../src/domain/errors'
import { vaultIdFromSettingsYaml } from '../src/services/vaultSettings'
import { logElectronError } from './logger'

export type KnownVaultRefusal =
  | { ok: false; reason: 'no-folder' }
  | { ok: false; reason: 'unknown-vault' }
  | { ok: false; reason: 'identity-missing'; name: string; root: string }

export type KnownVaultTrust =
  | { ok: true; root: string; vaultId: string }
  | KnownVaultRefusal

/** The sentence the vault:trust-known rejection shows (the IPC reason stays the code). */
export function knownVaultRefusalMessage(refusal: KnownVaultRefusal): string {
  switch (refusal.reason) {
    case 'no-folder': return 'No vault folder was given.'
    case 'unknown-vault': return 'This folder is not a known vault. Choose it with “Mount another vault…”.'
    case 'identity-missing': return `${refusal.name} no longer carries its vault identity at ${refusal.root}. Choose it with “Mount another vault…”.`
  }
}

/**
 * Mounting a known vault (multi-vault M2) without the folder chooser.
 *
 * The vault registry lives in renderer-writable app settings, so a registry
 * path alone is not trusted: the folder must also still carry the registered
 * durable id in its own `settings/settings.yaml`. A renderer cannot forge that
 * file outside the roots it can already write, so this grants nothing the
 * chooser has not granted before.
 */
export function knownVaultRootForMount(
  settings: Record<string, unknown>,
  requestedRoot: string,
  readSettingsYaml: (root: string) => string | undefined,
): KnownVaultTrust {
  if (typeof requestedRoot !== 'string' || !requestedRoot.trim()) return { ok: false, reason: 'no-folder' }
  const root = resolveComparableRoot(requestedRoot)
  const { vaults } = normalizeAppSettingsWithVaultIdentity(settings)
  const record = Object.values(vaults).find((vault) => resolveComparableRoot(vault.path) === root)
  if (!record) return { ok: false, reason: 'unknown-vault' }
  const text = readSettingsYaml(root)
  const vaultId = text === undefined ? undefined : vaultIdFromSettingsYaml(text)
  if (!vaultId || vaultId !== record.id) return { ok: false, reason: 'identity-missing', name: record.name, root }
  return { ok: true, root, vaultId }
}

/**
 * Mounting a folder main already trusts (`isTrusted`: the chooser or create flow granted it)
 * needs no registry record: its stamped id names it. A window that just mounted a vault from the
 * chooser may mount it again before its registry record is saved (the mounted set reconciles).
 * Null when the folder is not trusted or carries no id (then the registry check decides).
 */
export function grantedVaultRootForMount(requestedRoot: string, isTrusted: (root: string) => boolean, readSettingsYaml: (root: string) => string | undefined): KnownVaultTrust | null {
  if (typeof requestedRoot !== 'string' || !requestedRoot.trim()) return null
  const root = resolveComparableRoot(requestedRoot)
  if (!isTrusted(root)) return null
  const text = readSettingsYaml(root)
  const vaultId = text === undefined ? undefined : vaultIdFromSettingsYaml(text)
  return vaultId ? { ok: true, root, vaultId } : null
}

/**
 * The registry records a window's mounted-set save may add (multi-vault M2): a vault mounted
 * from the folder chooser is not in the registry yet, and the renderer names its record. The
 * registry is what later grants trust without the chooser (`knownVaultRootForMount`), so a
 * record is taken only when its folder is a trusted vault root main granted (`trustedRoot`,
 * the resolved root or null) that carries the record's id in its own settings.yaml. Anything
 * else is dropped.
 */
export async function vaultRecordsToRegister(
  records: Record<string, VaultRecord>,
  deps: { trustedRoot: (path: string) => Promise<string | null>; readSettingsYaml: (root: string) => string | undefined },
): Promise<Record<string, VaultRecord>> {
  const accepted: Record<string, VaultRecord> = {}
  for (const record of Object.values(records)) {
    const root = await deps.trustedRoot(record.path)
    if (!root) continue
    const text = deps.readSettingsYaml(root)
    if (text === undefined || vaultIdFromSettingsYaml(text) !== record.id) continue
    accepted[record.id] = { id: record.id, name: record.name, path: root }
  }
  return accepted
}

type VaultIdRootDeps = { stampedId: (root: string) => Promise<string | undefined>; pathId: (root: string) => string; registry: Record<string, VaultRecord> }

/**
 * The folder among `roots` (the folders a window opened) that `vaultId` names: its stamped id,
 * its path-derived fallback id (an unstamped vault, a copy kept apart), or a registry record
 * naming that folder. Undefined when it names none of them.
 */
export async function vaultRootNamedBy(vaultId: string, roots: readonly string[], deps: VaultIdRootDeps): Promise<string | undefined> {
  if (!vaultId) return undefined
  const registered = deps.registry[vaultId]?.path
  for (const root of roots) {
    if (deps.pathId(root) === vaultId || (registered && resolveComparableRoot(registered) === resolveComparableRoot(root))) return root
    if (await deps.stampedId(root) === vaultId) return root
  }
  return undefined
}

/** Every id that names one of `roots`: the stamped id, the path-derived id and the registry ids of the folder. */
export async function vaultIdsOfRoots(roots: readonly string[], deps: VaultIdRootDeps): Promise<ReadonlySet<string>> {
  const ids = new Set<string>()
  for (const root of roots) {
    ids.add(deps.pathId(root))
    const stamped = await deps.stampedId(root)
    if (stamped) ids.add(stamped)
    for (const [id, record] of Object.entries(deps.registry)) if (record.path && resolveComparableRoot(record.path) === resolveComparableRoot(root)) ids.add(id)
  }
  return ids
}

/** Is `vaultId` the id of a vault at one of `roots` (`vaultRootNamedBy`)? */
export async function vaultIdNamesRoot(vaultId: string, roots: readonly string[], deps: VaultIdRootDeps): Promise<boolean> {
  return (await vaultRootNamedBy(vaultId, roots, deps)) !== undefined
}

export function readVaultSettingsYamlSync(root: string): string | undefined {
  try {
    return readFileSync(join(root, 'settings', 'settings.yaml'), 'utf8')
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('vault.settings_yaml_unreadable', error)
    return undefined
  }
}
