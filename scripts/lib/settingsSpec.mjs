import { parse } from 'smol-toml'

export const settingStores = ['app', 'session', 'device', 'vault']
export const settingTypes = ['boolean', 'number', 'integer', 'text', 'enum', 'list', 'map', 'custom']
/** The seven groups of the Settings screen (src/app/panelMeta.ts settingsPanelMeta.groups). */
export const settingGroups = ['vault', 'ai', 'integrations', 'recovery', 'appearance', 'profile', 'security']
export const settingControls = ['toggle', 'radio', 'select', 'range', 'text', 'none']
const mapKeyKinds = ['vault', 'root', 'device', 'browser', 'path', 'logId', 'field']
const mapValueTypes = ['text', 'nonEmptyText', 'timestamp', 'number', 'boolean', 'record', 'textList']
const platformNames = ['desktop', 'ipad', 'iphone']
/** Names a TOML string may give to code. Closed: the code lives in src/domain/settings/settingRegistries.ts. */
export const closedNames = {
  computedDefault: ['layoutDensityForDeviceClass', 'embeddingModelFromCatalog'],
  normalize: ['ollamaBaseUrl', 'positiveEpochMs', 'trimmedText', 'trimmedTextOrNull', 'connectOriginList'],
  parser: ['selectedModel', 'ollamaModelSource', 'codingAgentMcpServers', 'bluetoothDeviceIdentity', 'vaults', 'lastActiveVaultId', 'windows', 'ipadPowerDim', 'usageTotals'],
  beforeSet: ['requestNotificationPermission'],
  onChange: ['setWeekStartOverride', 'setLearnDayStartHour'],
  labelFrom: ['weekStartOptionLabel', 'hourOfDayLabel', 'secondsLabel'],
}
/** `showWhen` and `disabledWhen`: `<settingKey> == <literal>`, `<settingKey> != <literal>`, or `platform == desktop|mobile`. */
const expressionPattern = /^(?:platform (?:==|!=) (?:desktop|mobile)|[a-zA-Z][A-Za-z0-9]* (?:==|!=) (?:true|false|-?\d+|'[^']*'))$/u

const settingSpec = {
  key: 'string', store: { enum: settingStores }, type: { enum: settingTypes }, default: 'any', doc: 'string',
  options: 'array', optionLabels: 'table', optionAriaLabels: 'table', min: 'number', max: 'number', clamp: 'boolean', nullable: 'boolean',
  itemType: { enum: ['text', 'number'] }, mapKey: { enum: mapKeyKinds }, valueType: { enum: mapValueTypes }, entryRequires: 'string[]',
  computedDefault: { enum: closedNames.computedDefault }, normalize: { enum: closedNames.normalize }, parser: { enum: closedNames.parser },
  writer: { enum: ['renderer', 'main', 'native'] }, platforms: { enums: platformNames }, owner: { enum: ['swift'] },
  writeMode: { enum: ['whole', 'entries', 'add'] }, removable: 'boolean', shellState: 'boolean', native: 'boolean',
  merge: { enum: ['scalar', 'earliest', 'latest', 'primary'] }, validate: { enum: ['id', 'instant', 'text', 'enum', 'boolean'] },
  label: 'string', ariaLabel: 'string', help: 'string', className: 'string', group: { enum: settingGroups }, order: 'integer', control: { enum: settingControls },
  showWhen: 'expression', disabledWhen: 'expression', commit: { enum: ['immediate', 'blur'] },
  labelFrom: { enum: closedNames.labelFrom }, beforeSet: { enum: closedNames.beforeSet }, onChange: { enum: closedNames.onChange },
}
const sectionSpec = { id: 'string', title: 'string', group: { enum: settingGroups }, order: 'integer', platforms: { enums: platformNames }, keys: 'string[]', extra: 'string' }
const fileSpec = { doc: 'string', area: 'string', file: { table: { path: 'string', format: { enum: ['yaml'] }, primaryClock: 'string' } }, setting: { rows: settingSpec }, section: { rows: sectionSpec } }

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = row[j]
      row[j] = next
    }
  }
  return row[b.length]
}

function typeProblem(spec, value) {
  if (spec === 'any') return null
  const isTable = typeof value === 'object' && value !== null && !Array.isArray(value)
  if (spec === 'string') return typeof value === 'string' ? null : 'expected a string'
  if (spec === 'boolean') return typeof value === 'boolean' ? null : 'expected a boolean'
  if (spec === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : 'expected a number'
  if (spec === 'integer') return Number.isInteger(value) ? null : 'expected an integer'
  if (spec === 'array') return Array.isArray(value) ? null : 'expected an array'
  if (spec === 'table') return isTable ? null : 'expected a table'
  if (spec === 'string[]') return Array.isArray(value) && value.every((item) => typeof item === 'string') ? null : 'expected an array of strings'
  if (spec === 'expression') return typeof value === 'string' && expressionPattern.test(value) ? null : 'expected "<settingKey> == <literal>" or "platform == desktop|mobile"'
  if (spec.enum) return spec.enum.includes(value) ? null : `expected one of ${spec.enum.join(', ')}`
  if (spec.enums) return Array.isArray(value) && value.every((item) => spec.enums.includes(item)) ? null : `expected a list drawn from ${spec.enums.join(', ')}`
  return null
}

function checkTable(spec, value, where, errors) {
  for (const [key, item] of Object.entries(value)) {
    const entry = spec[key]
    if (entry === undefined) {
      const near = Object.keys(spec).find((name) => distance(name, key) <= 2)
      errors.push(`${where}: unknown key "${key}"${near ? ` (did you mean "${near}"?)` : ''}`)
      continue
    }
    if (entry.rows) {
      if (!Array.isArray(item)) { errors.push(`${where}.${key}: expected an array of tables`); continue }
      item.forEach((row, index) => checkTable(entry.rows, row, `${where}.${key}[${index}]`, errors))
    } else if (entry.table) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) errors.push(`${where}.${key}: expected a table`)
      else checkTable(entry.table, item, `${where}.${key}`, errors)
    } else {
      const problem = typeProblem(entry, item)
      if (problem) errors.push(`${where}.${key}: ${problem}`)
    }
  }
}

const hasValue = (value) => value !== undefined

function resolveSetting(raw, area, where, errors) {
  const fail = (message) => errors.push(`${where}: ${message}`)
  for (const required of ['key', 'store', 'type']) if (raw[required] === undefined) fail(`missing "${required}"`)
  const type = raw.type
  if (type === 'enum' && !(Array.isArray(raw.options) && raw.options.length > 0)) fail('an enum needs "options"')
  if (type !== 'enum' && hasValue(raw.options)) fail('"options" is only for an enum')
  if (type === 'list' && raw.itemType === undefined) fail('a list needs "itemType"')
  if (type !== 'list' && hasValue(raw.itemType)) fail('"itemType" is only for a list')
  if (type === 'map' && (raw.mapKey === undefined || raw.valueType === undefined)) fail('a map needs "mapKey" and "valueType"')
  if (type !== 'map' && (hasValue(raw.mapKey) || hasValue(raw.valueType) || hasValue(raw.entryRequires))) fail('"mapKey", "valueType" and "entryRequires" are only for a map')
  if (type === 'custom' && raw.parser === undefined) fail('a custom setting needs "parser"')
  if (type !== 'custom' && hasValue(raw.parser)) fail('"parser" is only for a custom setting')
  if ((hasValue(raw.min) || hasValue(raw.max) || raw.clamp) && type !== 'number' && type !== 'integer') fail('"min", "max" and "clamp" are only for a number or integer')
  if (raw.clamp && !(hasValue(raw.min) && hasValue(raw.max))) fail('"clamp" needs "min" and "max"')
  if (hasValue(raw.min) && hasValue(raw.max) && raw.min > raw.max) fail('"min" is above "max"')
  if (raw.removable && !raw.nullable) fail('"removable" needs "nullable" (a removed key is written as null)')
  if ((raw.writeMode === 'entries' || raw.writeMode === 'add') && type !== 'map' && type !== 'custom') fail(`writeMode "${raw.writeMode}" is only for a map or custom setting`)
  if (raw.owner === 'swift' && raw.writer !== 'native') fail('owner "swift" needs writer "native"')
  if (raw.store !== 'vault' && (hasValue(raw.merge) || hasValue(raw.validate))) fail('"merge" and "validate" are only for the vault store')
  if (raw.store === 'vault' && hasValue(raw.writer) && raw.writer !== 'renderer') fail('a vault setting is written by the renderer')
  if (raw.default !== undefined && raw.default !== null) {
    const ok = { boolean: typeof raw.default === 'boolean', number: typeof raw.default === 'number', integer: Number.isInteger(raw.default), text: typeof raw.default === 'string',
      enum: Array.isArray(raw.options) && raw.options.includes(raw.default), list: Array.isArray(raw.default), map: typeof raw.default === 'object' && !Array.isArray(raw.default), custom: true }[type]
    if (ok === false) fail(`"default" does not fit type ${type}`)
  }
  if (raw.default === null && !raw.nullable && type !== 'custom') fail('a null "default" needs "nullable"')
  const nullable = raw.nullable ?? false
  return {
    key: raw.key, area, store: raw.store, type,
    default: raw.default === undefined ? (nullable ? null : type === 'boolean' ? false : type === 'list' ? [] : type === 'map' ? {} : null) : raw.default,
    doc: raw.doc ?? null, options: raw.options ?? null, optionLabels: raw.optionLabels ?? null, optionAriaLabels: raw.optionAriaLabels ?? null,
    min: raw.min ?? null, max: raw.max ?? null, clamp: raw.clamp ?? false, nullable,
    itemType: raw.itemType ?? null, mapKey: raw.mapKey ?? null, valueType: raw.valueType ?? null, entryRequires: raw.entryRequires ?? [],
    computedDefault: raw.computedDefault ?? null, normalize: raw.normalize ?? null, parser: raw.parser ?? null,
    writer: raw.writer ?? 'renderer', platforms: raw.platforms ?? [], owner: raw.owner ?? null,
    writeMode: raw.writeMode ?? 'whole', removable: raw.removable ?? false, shellState: raw.shellState ?? false, native: raw.native ?? false,
    merge: raw.merge ?? null, validate: raw.validate ?? null,
    ui: { label: raw.label ?? null, ariaLabel: raw.ariaLabel ?? null, help: raw.help ?? null, className: raw.className ?? null, group: raw.group ?? null, order: raw.order ?? null, control: raw.control ?? null,
      showWhen: raw.showWhen ?? null, disabledWhen: raw.disabledWhen ?? null, commit: raw.commit ?? 'immediate',
      labelFrom: raw.labelFrom ?? null, beforeSet: raw.beforeSet ?? null, onChange: raw.onChange ?? null },
  }
}

/** `files` is a list of `{ name, text }`, name being the file name such as `display.settings.toml`. Returns `{ errors, table }`. */
export function resolveSettings(files) {
  const errors = []
  const settings = {}
  const sections = []
  const areas = {}
  const vaultFiles = {}
  for (const { name, text } of files) {
    let raw
    try { raw = parse(text) } catch (error) { errors.push(`${name}: ${error.message}`); continue }
    checkTable(fileSpec, raw, name, errors)
    const stem = name.replace(/\.settings\.toml$/u, '')
    const area = raw.area ?? stem
    if (area !== stem) errors.push(`${name}: area "${area}" must equal the file name "${stem}"`)
    areas[area] = { doc: raw.doc ?? null }
    const vaultKeys = []
    for (const [index, row] of (raw.setting ?? []).entries()) {
      const where = `${name}: setting[${index}]${row.key ? ` (${row.key})` : ''}`
      const resolved = resolveSetting(row, area, where, errors)
      if (settings[resolved.key]) errors.push(`${where}: key "${resolved.key}" is also in ${settings[resolved.key].area}`)
      settings[resolved.key] = resolved
      if (resolved.store === 'vault') vaultKeys.push(resolved.key)
      if (resolved.store === 'vault' && !raw.file) errors.push(`${where}: a vault setting needs a [file] table in its area file`)
    }
    // A vault file's keys are listed in the order the area file declares them: that is the order a written file holds them.
    if (raw.file) vaultFiles[raw.file.path ?? `settings/${area}.yaml`] = { area, format: raw.file.format ?? 'yaml', primaryClock: raw.file.primaryClock ?? null, keys: vaultKeys }
    for (const section of raw.section ?? []) sections.push({ id: section.id, title: section.title, group: section.group, order: section.order ?? 0, platforms: section.platforms ?? [], keys: section.keys ?? [], extra: section.extra ?? null, area })
  }
  const vaultPaths = Object.keys(vaultFiles)
  if (vaultPaths.length > 1) errors.push(`more than one vault settings file is declared: ${vaultPaths.join(', ')}`)
  for (const [filePath, config] of Object.entries(vaultFiles)) {
    if (config.primaryClock && !config.keys.includes(config.primaryClock)) errors.push(`primaryClock "${config.primaryClock}" is not a vault key of ${filePath}`)
  }
  for (const section of sections) {
    for (const key of section.keys) if (!settings[key]) errors.push(`section "${section.id}": unknown setting "${key}"`)
  }
  const ids = sections.map((section) => section.id)
  for (const id of ids.filter((id, index) => ids.indexOf(id) !== index)) errors.push(`section id "${id}" is used twice`)
  sections.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
  for (const [key, entry] of Object.entries(settings)) {
    for (const field of ['showWhen', 'disabledWhen']) {
      const match = entry.ui[field]?.match(/^([a-zA-Z][A-Za-z0-9]*) (?:==|!=)/u)
      if (match && match[1] !== 'platform' && !settings[match[1]]) errors.push(`${key}.${field}: unknown setting "${match[1]}"`)
    }
  }
  const sortedSettings = Object.fromEntries(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return { errors, table: { version: 1, groups: settingGroups, areas, files: vaultFiles, settings: sortedSettings, sections } }
}

const valueTypescript = { text: 'string', nonEmptyText: 'string', timestamp: 'string', number: 'number', boolean: 'boolean', record: 'Readonly<Record<string, unknown>>', textList: 'readonly string[]' }

function typescriptType(entry) {
  const orNull = entry.nullable ? ' | null' : ''
  switch (entry.type) {
    case 'boolean': return `boolean${orNull}`
    case 'number': case 'integer': return `number${orNull}`
    case 'text': return `string${orNull}`
    case 'enum': return `${entry.options.map((option) => JSON.stringify(option)).join(' | ')}${orNull}`
    case 'list': return `readonly ${entry.itemType === 'number' ? 'number' : 'string'}[]${orNull}`
    case 'map': return `Readonly<Record<string, ${valueTypescript[entry.valueType]}>>${orNull}`
    default: return 'unknown'
  }
}

export const appSettingsRelativePath = 'settings/app-settings.json'

const swiftTypeName = (key) => key.replace(/^./u, (letter) => letter.toUpperCase())
const swiftLiteral = (value) => (typeof value === 'string' ? JSON.stringify(value) : String(value))

/** The Swift constants for the settings Swift reads or owns (`native = true` or `owner = "swift"`). */
export function settingConstantsSwiftSource(table) {
  const entries = Object.values(table.settings).filter((entry) => entry.native || entry.owner === 'swift')
  const keys = entries.map((entry) => `  public static let ${entry.key} = ${JSON.stringify(entry.key)}`).join('\n')
  const defaults = entries.flatMap((entry) => {
    if (entry.default === null || entry.default === undefined) return []
    if (typeof entry.default === 'object' && !Array.isArray(entry.default)) {
      const inner = Object.entries(entry.default).map(([name, value]) => `    public static let ${name} = ${swiftLiteral(value)}`).join('\n')
      return [`  public enum ${swiftTypeName(entry.key)} {\n${inner}\n  }`]
    }
    return [`  public static let ${entry.key} = ${swiftLiteral(entry.default)}`]
  }).join('\n\n')
  return `// Generated by scripts/generate-settings.mjs from settings/*.settings.toml.
// Do not edit by hand - run \`npm run config:generate\`.
import Foundation

/// The file Swift and the web layer share on iOS (src/platform/capacitorPlatformApi.ts mobileAppSettingsPath).
public enum SettingFile {
  public static let appSettingsRelativePath = ${JSON.stringify(appSettingsRelativePath)}
}

/// The settings Swift reads or owns: \`native = true\` or \`owner = "swift"\` in the table.
public enum SettingKey {
${keys}
}

/// Each one's default, the same value the TypeScript reader returns.
public enum SettingDefault {
${defaults}
}
`
}

/** The keys of the one vault settings file, in the order a written file holds them. Null when no vault file is declared. */
export function vaultSettingKeysSource(table) {
  const [file] = Object.entries(table.files)
  if (!file) return null
  const [path, config] = file
  const entries = config.keys.map((key) => table.settings[key])
  const validation = entries.map((entry) => `  ${entry.key}: ${JSON.stringify({ validate: entry.validate ?? 'text' })},`).join('\n')
  return `// Generated by scripts/generate-settings.mjs from settings/*.settings.toml.
// Do not edit by hand - run \`npm run config:generate\`.
// The keys of ${path} in the order a written file holds them, and what each must hold. Small on
// purpose: src/services/vaultSettings.ts is part of the device index bundle.

export const vaultSettingKeys = ${JSON.stringify(config.keys)} as const

export type VaultSettingKey = (typeof vaultSettingKeys)[number]

export const vaultSettingValidation: Readonly<Record<VaultSettingKey, { readonly validate: 'id' | 'instant' | 'text' | 'enum' | 'boolean' }>> = {
${validation}
}

export const vaultSettingsFormatDefault = ${JSON.stringify(table.settings.format.default)}
`
}

export function settingTypesSource(table) {
  const entries = Object.values(table.settings)
  const custom = entries.filter((entry) => entry.type === 'custom').map((entry) => JSON.stringify(entry.key))
  return `// Generated by scripts/generate-settings.mjs from settings/*.settings.toml.
// Do not edit by hand - run \`npm run config:generate\`.

/** The value each setting holds once read. A custom setting is \`unknown\` here: src/domain/settings/settingTypes.ts types it. */
export type GeneratedSettingValues = {
${entries.map((entry) => `  readonly ${entry.key}: ${typescriptType(entry)}`).join('\n')}
}

export type SettingKey = keyof GeneratedSettingValues

/** The settings read by a named parser. */
export type CustomSettingKey = ${custom.length ? custom.join(' | ') : 'never'}
`
}
