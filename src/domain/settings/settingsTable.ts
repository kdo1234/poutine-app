import table from '../../../settings/settings.generated.json' with { type: 'json' }
import type { SettingKey } from '../settingTypes.generated'

export type SettingEntry = {
  readonly key: string
  readonly area: string
  readonly store: string
  readonly type: string
  readonly default: unknown
  readonly options: readonly (string | number)[] | null
  readonly optionLabels: Readonly<Record<string, string>> | null
  readonly optionAriaLabels: Readonly<Record<string, string>> | null
  readonly min: number | null
  readonly max: number | null
  readonly clamp: boolean
  readonly nullable: boolean
  readonly itemType: string | null
  readonly mapKey: string | null
  readonly valueType: string | null
  readonly entryRequires: readonly string[]
  readonly computedDefault: string | null
  readonly normalize: string | null
  readonly parser: string | null
  readonly writer: string
  readonly platforms: readonly string[]
  readonly owner: string | null
  readonly writeMode: string
  readonly removable: boolean
  readonly shellState: boolean
  readonly native: boolean
  readonly ui: {
    readonly label: string | null
    readonly ariaLabel: string | null
    readonly help: string | null
    readonly className: string | null
    readonly group: string | null
    readonly control: string | null
    readonly labelFrom: string | null
    readonly order: number | null
    readonly onChange: string | null
    readonly beforeSet: string | null
  }
}

export type SettingsSectionEntry = {
  id: string
  title: string
  group: string
  order: number
  platforms: readonly string[]
  keys: readonly string[]
  extra: string | null
}

export const settingsTable: { readonly settings: Readonly<Record<string, SettingEntry>> } = table

/** `settings/settings.yaml` keys in declaration order. Only this module imports the generated table. */
export const vaultSettingsFileKeys: readonly string[] = table.files['settings/settings.yaml'].keys

export const settingsSections: readonly SettingsSectionEntry[] = table.sections

export function settingEntry(key: string): SettingEntry {
  const entry = settingsTable.settings[key]
  if (!entry) throw new Error(`Unknown setting "${key}".`)
  return entry
}

/** A section key is one of the table's settings, or this throws. */
export function asSettingKey(key: string): SettingKey {
  settingEntry(key)
  return key as SettingKey
}
