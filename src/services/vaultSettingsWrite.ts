import { isMap, parseDocument, type Document } from 'yaml'
import { platformApi } from '../platform/platformApi'
import { updateVaultTextFile } from './vaultTextFileWrite'
import { vaultSettingKeys } from './vaultSettingKeys.generated'
import { defaultVaultSettings, parseVaultSettings, serializeVaultSettings, vaultSettingsFormat, vaultSettingsPath, type VaultSettings } from './vaultSettings'

/* The settings.yaml writer, apart from the reader (vaultSettings.ts) so the device index
 * bundle, which only reads a vault id, does not carry the YAML document library. */

/** A key's value as the file holds it (the document reads a bare timestamp as its text) is the
 *  value to write: a createdAt is the same when it is the same instant (FR58). */
function sameSettingsValue(key: string, written: unknown, value: unknown) {
  if (written === value) return true
  return key === 'createdAt' && typeof written === 'string' && typeof value === 'string' && Date.parse(written) === Date.parse(value) && !Number.isNaN(Date.parse(value))
}

/** `settings` over the file as it is now, edited in place through the comment-keeping YAML
 *  document (FR58, STORE-4): comments, unknown keys, a BOM, CRLF line endings and every value
 *  that did not change stay as written; a changed key keeps its place, a new one goes after the
 *  known key before it, and a known key the settings no longer hold is removed. */
function editedSettingsText(current: string, values: Record<string, unknown>): string {
  const bom = current.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = current.slice(bom.length)
  const crlf = body.includes('\r\n')
  const document: Document = parseDocument(body.replace(/\r\n/gu, '\n'))
  // A file of comments only has no mapping yet (settingsDocument refused every other non-mapping).
  if (document.contents === null) document.contents = document.createNode({})
  const map = document.contents
  let changed = false
  if (!isMap(map)) throw new Error("settings.yaml doesn't hold settings: it must be a list of name: value lines.")
  for (const [index, key] of vaultSettingKeys.entries()) {
    const value = values[key]
    if (value === undefined) {
      changed = document.delete(key) || changed
      continue
    }
    if (document.has(key)) {
      if (sameSettingsValue(key, document.get(key), value)) continue
      document.set(key, value)
      changed = true
      continue
    }
    changed = true
    const before = vaultSettingKeys.slice(0, index).map((name) => map.items.findIndex((pair) => (pair.key as { value?: unknown } | null)?.value === name))
    map.items.splice(Math.max(-1, ...before) + 1, 0, document.createPair(key, value))
  }
  // Nothing to change: the file stays byte for byte as it is.
  if (!changed) return current
  const text = document.toString({ lineWidth: 0, flowCollectionPadding: false })
  return `${bom}${crlf ? text.replace(/\n/gu, '\r\n') : text}`
}

/** The text to save for `settings` over the file as it is now: unknown keys, comments and
 *  a stamped identity the caller does not carry are kept. */
function settingsTextOver(current: string | null, settings: VaultSettings): string {
  if (current === null) return serializeVaultSettings(settings)
  const onDisk = parseVaultSettings(current)
  const sameVault = settings.vaultId === onDisk.vaultId
  const identity = settings.vaultId
    ? { vaultId: settings.vaultId, createdAt: settings.createdAt || (sameVault ? onDisk.createdAt : undefined), name: settings.name || (sameVault ? onDisk.name : undefined) }
    : { vaultId: onDisk.vaultId, createdAt: onDisk.createdAt, name: onDisk.name }
  return editedSettingsText(current, {
    format: vaultSettingsFormat,
    ...(identity.vaultId ? { vaultId: identity.vaultId, createdAt: identity.createdAt || undefined, name: identity.name || undefined } : {}),
    systemPrompt: settings.systemPrompt,
    learnCourseChoice: settings.learnCourseChoice ?? onDisk.learnCourseChoice,
    sharedVault: settings.sharedVault ?? onDisk.sharedVault,
  })
}

/** settings.yaml with `sharedVault: true` set, every other line as it was (main marks a vault it just opened as shared). */
export function settingsTextMarkedShared(current: string | null): string {
  return settingsTextOver(current, { ...(current === null ? defaultVaultSettings : parseVaultSettings(current)), sharedVault: true })
}

/**
 * Saves settings.yaml through compare-before-write: unknown keys on disk are
 * kept, an unreadable file or one in another format is never overwritten.
 */
export async function saveVaultSettings(root: string, settings: VaultSettings) {
  const api = platformApi()
  if (!api?.writeFile && !api?.writeFileIfUnchanged) throw new Error('Vault API is unavailable.')
  const path = vaultSettingsPath(root)
  const { content } = await updateVaultTextFile(path, { next: (current) => settingsTextOver(current, settings) })
  return { path, content: content ?? '' }
}

/** Sets only the given fields over settings.yaml as it is on disk now
 *  (compare-before-write; everything else, known or unknown, is kept).
 *  Returns the settings as the file holds them afterwards. */
export async function patchVaultSettings(root: string, patch: Partial<Omit<VaultSettings, 'currentUserId'>>): Promise<VaultSettings> {
  const api = platformApi()
  if (!api?.writeFile && !api?.writeFileIfUnchanged) throw new Error('Vault API is unavailable.')
  const { content } = await updateVaultTextFile(vaultSettingsPath(root), {
    next: (current) => settingsTextOver(current, { ...(current === null ? defaultVaultSettings : parseVaultSettings(current)), ...patch }),
  })
  return content === null ? { ...defaultVaultSettings, ...patch } : parseVaultSettings(content)
}

