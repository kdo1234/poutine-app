import { load } from 'js-yaml'
import { vaultSettingKeys, vaultSettingValidation } from './vaultSettingKeys.generated'

/**
 * The settings.yaml read (RULE-1). scripts/build-vault-identity-bundle.mjs bundles this file
 * through vaultIdentityBundleEntry.ts; vaultSettings.ts and vaultIdentityService.ts re-export it.
 * A file this parser refuses has no vault id. No Node or DOM API is reachable from here.
 */
export const vaultSettingsFormat = 'poutine.settings.v1'

export interface VaultSettings {
  systemPrompt: string
  /**
   * Never in settings.yaml: the current user lives in device-local app settings
   * (`currentUserByVault`), since a synced vault must not carry the identity of the
   * person operating one particular device. Loaders overlay the device-local value
   * here so consumers see one field; the file's parser always leaves it empty.
   */
  currentUserId: string
  /** Durable vault identity — independent of the filesystem path. Stamped once by ensureVaultIdentity(). */
  vaultId?: string
  createdAt?: string
  name?: string
  /** The scheduler Learn card reviews use (src/learn/learnSchedulerSetting.ts):
   *  synced with the vault, because the card schedules it produces sync too (STORE-8). */
  /** The Learn course last chosen, as `<instant> <course id>` (src/learn/domain/courses.ts): synced so
   *  Learn opens on the same course on every device (STORE-8). */
  learnCourseChoice?: string
  /** True for a vault others can push to: every device keeps `chat/` out of git there (src/app/sharedVaultChats.ts). Synced with the vault, so a flag one device sets reaches the rest. */
  sharedVault?: boolean
}

function isText(value: unknown): value is string {
  return typeof value === 'string'
}

/** What each key this build knows must hold. A wrong-typed known key throws. The sync core runs this parser. */
// Unreadable means stop, never default: a wrong-typed known key throws, whatever the table's other stores do on a wrong value.
const validators: Record<'id' | 'instant' | 'text' | 'enum' | 'boolean', { valid: (value: unknown) => boolean; expected: string }> = {
  text: { valid: isText, expected: 'text' },
  boolean: { valid: (value) => typeof value === 'boolean', expected: 'true or false' },
  // An id is printable ASCII without spaces.
  id: { valid: (value) => typeof value === 'string' && /^[\x21-\x7e]+$/u.test(value), expected: 'an id of letters, digits and punctuation, without spaces' },
  // A bare YAML timestamp (js-yaml's Date) is a date too (FR58).
  instant: { valid: (value) => isText(value) || (value instanceof Date && !Number.isNaN(value.getTime())), expected: 'a date' },
  enum: { valid: () => false, expected: 'one of its choices' },
}
const settingsKeyTypes = Object.fromEntries(vaultSettingKeys.map((key) => [key, validators[vaultSettingValidation[key].validate]]))

function yamlLine(error: unknown): number | null {
  const line = (error as { mark?: { line?: unknown } } | null)?.mark?.line
  return typeof line === 'number' ? line + 1 : null
}

/** The settings file as a YAML mapping, every known key checked. Throws on a different known
 *  format, and on a settings.yaml that can't be used as it is (FR59, FR60): a syntax error, a
 *  non-mapping, a file without its `format` line, or a wrong-typed key. The message is plain and
 *  names the line or the key. The file is never rewritten over and a malformed vaultId is never
 *  restamped: every load, save and stamp of a file that throws this stops. */
function settingsDocument(raw: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = raw.trim() ? load(raw) : {}
  } catch (error) {
    const line = yamlLine(error)
    throw new Error(`settings.yaml has a formatting error${line ? ` on line ${line}` : ''}, so its settings can't be read.`, { cause: error })
  }
  if (parsed === null || parsed === undefined) return {}
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error("settings.yaml doesn't hold settings: it must be a list of name: value lines.")
  const data = parsed as Record<string, unknown>
  if (Object.keys(data).length > 0 && !('format' in data)) throw new Error(`settings.yaml has no format line (format: ${vaultSettingsFormat}), so it isn't a settings file this app reads.`)
  if (typeof data.format === 'string' && data.format !== vaultSettingsFormat) throw new Error('Unsupported vault settings format.')
  for (const [key, type] of Object.entries(settingsKeyTypes)) {
    if (key in data && !type.valid(data[key])) throw new Error(`settings.yaml has a wrong value for ${key}: it must be ${type.expected}.`)
  }
  return data
}

export function parseVaultSettings(raw: string): VaultSettings {
  const data = settingsDocument(raw)
  return {
    systemPrompt: typeof data.systemPrompt === 'string' ? data.systemPrompt : '',
    currentUserId: '',
    ...(typeof data.vaultId === 'string' && data.vaultId ? { vaultId: data.vaultId } : {}),
    ...(typeof data.createdAt === 'string' && data.createdAt ? { createdAt: data.createdAt } : {}),
    ...(data.createdAt instanceof Date ? { createdAt: data.createdAt.toISOString() } : {}),
    ...(typeof data.name === 'string' && data.name ? { name: data.name } : {}),
    ...(typeof data.learnCourseChoice === 'string' && data.learnCourseChoice ? { learnCourseChoice: data.learnCourseChoice } : {}),
    ...(data.sharedVault === true ? { sharedVault: true } : {}),
  }
}

/**
 * The `vaultId` of a settings/settings.yaml text, or undefined when the text has none or this
 * parser refuses it. Swift `VaultIdentity.parseVaultId` runs this through the vault identity
 * bundle (shared/contracts/vault-identity).
 */
export function vaultIdFromSettingsYaml(text: string): string | undefined {
  try {
    return parseVaultSettings(text).vaultId
  } catch {
    // best-effort: text that is not a settings file has no vault id
    return undefined
  }
}

/** The vault id, or '' when the text has none or this parser refuses it. */
export function parseVaultIdFromSettingsYaml(text: string): string {
  return vaultIdFromSettingsYaml(text) ?? ''
}

/** True only when the file parses and `sharedVault` is true. A refused file is not shared. */
export function sharedVaultFromSettingsYaml(text: string): boolean {
  try {
    return parseVaultSettings(text).sharedVault === true
  } catch {
    // best-effort: a file this parser refuses is not marked shared
    return false
  }
}

/** True when this parser refuses the text. */
export function settingsYamlUnreadable(text: string): boolean {
  try {
    parseVaultSettings(text)
    return false
  } catch {
    // best-effort: refusal is the answer, not a second parser
    return true
  }
}
