import { dump } from 'js-yaml'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { vaultSettingsRelativePath } from '../domain/vaultConfigPaths'
import { platformApi } from '../platform/platformApi'
import { readVaultFile, unreadableFileError } from './vaultFileRead'
import { joinVaultPath, vaultIdForPath } from '../domain/vaultPathIdentity'
import { vaultSettingKeys, type VaultSettingKey } from './vaultSettingKeys.generated'
import { parseVaultSettings, vaultSettingsFormat, type VaultSettings } from './vaultSettingsRead'

export { parseVaultSettings, vaultIdFromSettingsYaml, vaultSettingsFormat, type VaultSettings } from './vaultSettingsRead'

export const defaultVaultSettings: VaultSettings = {
  systemPrompt: '',
  currentUserId: '',
}

const vaultIdAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'

export function generateVaultId() {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  let id = ''
  for (const byte of bytes) id += vaultIdAlphabet[byte % vaultIdAlphabet.length]
  return `vault_${id}`
}

export function vaultSettingsPath(root: string) {
  return joinVaultPath(root, vaultSettingsRelativePath)
}

/** A new settings file (an existing one is edited in place: vaultSettingsWrite.ts). */
export function serializeVaultSettings(settings: VaultSettings) {
  const values: Partial<Record<VaultSettingKey, unknown>> = {
    format: vaultSettingsFormat,
    ...(settings.vaultId ? { vaultId: settings.vaultId, ...(settings.createdAt ? { createdAt: settings.createdAt } : {}), ...(settings.name ? { name: settings.name } : {}) } : {}),
    systemPrompt: settings.systemPrompt,
    ...(settings.learnCourseChoice ? { learnCourseChoice: settings.learnCourseChoice } : {}),
    ...(settings.sharedVault ? { sharedVault: true } : {}),
  }
  return dump(Object.fromEntries(vaultSettingKeys.flatMap((key) => (values[key] === undefined ? [] : [[key, values[key]]]))), {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
    sortKeys: false,
  })
}

/**
 * Loads settings.yaml. Never writes (STORE-4).
 * - absent: a fresh vault — defaults (stamping may follow);
 * - unreadable: throws unreadableFileError's error — the session must not stamp,
 *   migrate or save over a file it could not read (READ-2);
 * - a different known format: throws.
 */
export async function loadVaultSettings(root: string): Promise<VaultSettings> {
  const api = platformApi()
  if (!api?.readFile || root === noVaultSelectedLabel) return defaultVaultSettings
  const path = vaultSettingsPath(root)
  const read = await readVaultFile(path)
  if (read.status === 'absent') return defaultVaultSettings
  if (read.status === 'unreadable') throw unreadableFileError(path, read.message)
  return parseVaultSettings(read.text)
}

/** The device-local settings key for a vault: its stamped id, or the path fallback while unstamped. */
export function vaultSettingsKeyFor(settings: Pick<VaultSettings, 'vaultId'>, root: string) {
  return settings.vaultId || vaultIdForPath(root)
}
