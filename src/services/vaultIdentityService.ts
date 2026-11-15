import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { logRuntimeError } from './logger'
import { vaultIdForPath, vaultNameFromPath } from '../domain/vaultPathIdentity'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import {
  defaultVaultSettings,
  generateVaultId,
  loadVaultSettings,
  vaultSettingsKeyFor,
  type VaultSettings,
} from './vaultSettings'
import { saveVaultSettings } from './vaultSettingsWrite'
import { readSetting } from '../domain/settings/readSetting'
import { notifyCurrentUserChanged } from './currentUserChanges'
import { writeAppSettingsEntry } from './appSettingsPatch'
import { carryRecordedVaultIdAdoptions } from './vaultIdAdoptionRecord'

export { parseVaultIdFromSettingsYaml, settingsYamlUnreadable, sharedVaultFromSettingsYaml } from './vaultSettingsRead'
import { nowDate } from '../domain/dateKeys'

/**
 * Vault identity + device-local current user (roadmap Theme 1.1 / 2.1).
 *
 * - A vault's durable identity (`vaultId`) lives in the synced
 *   `settings/settings.yaml` (see docs/vault-storage-boundary-plan.md).
 * - The current user is a property of the person at this device, NOT of the
 *   vault: it lives in device-local app settings under `currentUserByVault`,
 *   keyed by vaultId, and is never synced.
 */

/** The app-settings key holding the device-local current user per vault. */
export const currentUserByVaultKey = 'currentUserByVault'

function currentUserMapFrom(appSettings: Record<string, unknown> | null | undefined): Record<string, string> {
  const raw = readSetting(appSettings, 'currentUserByVault')
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => entry[1].length > 0))
}

async function readCurrentUserMap(): Promise<Record<string, string>> {
  try {
    const settings = await corePlatformApi()?.readAppSettings()
    return currentUserMapFrom(settings)
  } catch (error) {
    logRuntimeError('vault.current_user_read_failed', error)
    return {}
  }
}

export async function currentUserForVault(vaultKey: string): Promise<string> {
  const map = await readCurrentUserMap()
  return map[vaultKey] ?? ''
}

/**
 * The device-local current user for the vault at `root`: the one saved under its key (its stamped
 * `vaultId`). A vault that took a peer's id through LAN sync had its user moved to that id when it
 * took it (src/domain/vaultIdAdoption.ts), so nothing here follows the folder.
 */
export async function currentUserForVaultAt(settings: Pick<VaultSettings, 'vaultId'>, root: string): Promise<string> {
  let appSettings: Record<string, unknown> | null | undefined
  try {
    appSettings = await corePlatformApi()?.readAppSettings()
  } catch (error) {
    logRuntimeError('vault.current_user_at_read_failed', error)
    return ''
  }
  return currentUserFromAppSettings(appSettings, settings, root)
}

/** Pure form of currentUserForVaultAt over already-read app settings (also used by the Electron main process). */
export function currentUserFromAppSettings(appSettings: Record<string, unknown> | null | undefined, settings: Pick<VaultSettings, 'vaultId'>, root: string): string {
  return currentUserMapFrom(appSettings)[vaultSettingsKeyFor(settings, root)] ?? ''
}

export async function saveCurrentUserForVault(vaultKey: string, personId: string) {
  const api = platformApi()
  if (!api?.writeAppSettingsEntries) throw new Error('App settings API is unavailable.')
  const map = await readCurrentUserMap()
  if ((map[vaultKey] ?? '') === personId) return
  await writeAppSettingsEntry(currentUserByVaultKey, vaultKey, personId || undefined, api)
  notifyCurrentUserChanged()
}

/**
 * Read-only settings load with the device-local current user overlaid, so
 * consumers keep seeing a single effective `currentUserId`. Never writes.
 */
export async function loadEffectiveVaultSettings(root: string): Promise<VaultSettings> {
  const settings = await loadVaultSettings(root)
  if (root === noVaultSelectedLabel) return settings
  const local = await currentUserForVaultAt(settings, root)
  return { ...settings, currentUserId: local || settings.currentUserId }
}

/**
 * One-time-per-vault stamp, run on explicit vault open: stamps `vaultId`/`createdAt`/`name`
 * into settings.yaml when missing. Idempotent; the write is best-effort (a read-only vault
 * still opens, it just stays unstamped and keeps the path-derived fallback id). A settings
 * file that exists but can't be read rejects: nothing is stamped or saved over it (READ-2).
 * Returns effective settings (identity + device-local current user).
 */
// Single-flight per root: openVaultPath and the boot effect both stamp the same
// root back to back. Without this, each call reads an unstamped file, generates
// its own id and writes it — two durable ids for one vault, last write wins on
// disk while the session may keep the one that did not persist.
const inFlightVaultIdentity = new Map<string, Promise<VaultSettings>>()

export function ensureVaultIdentity(root: string): Promise<VaultSettings> {
  const pending = inFlightVaultIdentity.get(root)
  if (pending) return pending
  const run = stampVaultIdentity(root).finally(() => {
    if (inFlightVaultIdentity.get(root) === run) inFlightVaultIdentity.delete(root)
  })
  inFlightVaultIdentity.set(root, run)
  return run
}

async function stampVaultIdentity(root: string): Promise<VaultSettings> {
  if (root === noVaultSelectedLabel) return defaultVaultSettings
  const settings = await loadVaultSettings(root)
  let next: VaultSettings = settings
  const freshlyStamped = !next.vaultId
  if (freshlyStamped) {
    next = {
      ...next,
      vaultId: generateVaultId(),
      createdAt: nowDate().toISOString(),
      name: next.name || vaultNameFromPath(root),
    }
  }
  // An adoption whose live event no settings owner ran is carried now, before the user is read.
  if (!freshlyStamped) await carryRecordedVaultIdAdoptions(root, settings.vaultId).catch((error: unknown) => logRuntimeError('vault.id_adoptions_carry_failed', error))
  const effectiveCurrentUser = await currentUserForVault(next.vaultId as string)
  if (freshlyStamped) {
    try {
      await saveVaultSettings(root, next)
    } catch {
      // A stamp that did not persist must NOT become the session identity —
      // otherwise an unwritable vault gets a different random id (and a new
      // registry record) on every boot. Fall back to the path-derived id.
      next = settings
    }
  }
  return { ...next, currentUserId: effectiveCurrentUser }
}

/**
 * Gives a copied vault its own durable identity (multi-vault M2: a folder that
 * reuses another folder's vaultId is a copy — mounting both, or syncing them,
 * would treat two diverging vaults as one). Writes a fresh `vaultId` and
 * `createdAt` into the copy's settings.yaml and carries this device's current
 * user over to the new key. The original folder is never touched.
 */
export async function giveVaultNewIdentity(root: string): Promise<VaultSettings> {
  const settings = await loadVaultSettings(root)
  const previousKey = settings.vaultId || vaultIdForPath(root)
  const next: VaultSettings = {
    ...settings,
    vaultId: generateVaultId(),
    createdAt: nowDate().toISOString(),
    name: settings.name || vaultNameFromPath(root),
    currentUserId: '',
  }
  await saveVaultSettings(root, next)
  const currentUserId = await currentUserForVault(previousKey)
  if (currentUserId) {
    try {
      await saveCurrentUserForVault(next.vaultId as string, currentUserId)
    } catch (error) {
      logRuntimeError('vault.current_user_copy_failed', error)
      // The copy still opens; its user is re-picked.
    }
  }
  return { ...next, currentUserId }
}
