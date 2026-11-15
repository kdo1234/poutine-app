import { settingEntry, type SettingEntry } from './settingsTable'
import { computedDefaults, normalizers, settingParser } from './settingRegistries'
import { defaultSettingContext, type SettingContext } from './settingContext'
import type { SettingKey, SettingValues } from './settingTypes'

type SettingProblem = 'wrong-type' | 'out-of-range' | 'unknown-option'
export type CheckedSetting = { readonly value: unknown; readonly problem: SettingProblem | null }

/** The platform name the table uses for a device class: a Mac or Windows PC is `desktop`. */
function settingPlatform(deviceClass: SettingContext['deviceClass']): 'desktop' | 'ipad' | 'iphone' {
  switch (deviceClass) {
    case 'ipad':
    case 'iphone':
      return deviceClass
    default:
      return 'desktop'
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function defaultFor(entry: SettingEntry, context: SettingContext): unknown {
  if (entry.computedDefault) {
    const compute = computedDefaults[entry.computedDefault]
    if (!compute) throw new Error(`Setting "${entry.key}" names the computed default "${entry.computedDefault}", which has no code.`)
    return compute(context)
  }
  return entry.default
}

function entryValueFits(entry: SettingEntry, value: unknown): boolean {
  switch (entry.valueType) {
    case 'text': return typeof value === 'string'
    case 'nonEmptyText': return typeof value === 'string' && value.length > 0
    case 'timestamp': return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'record': return isPlainObject(value) && entry.entryRequires.every((name) => typeof value[name] === 'string')
    case 'textList': return Array.isArray(value) && value.every((item) => typeof item === 'string')
    default: throw new Error(`Setting "${entry.key}" has the unknown map value type "${entry.valueType}".`)
  }
}

/** The value `raw` holds for `entry`: a missing value is the default; a wrong one is the default and a problem. */
export function checkSettingValue(entry: SettingEntry, rawValue: unknown, context: SettingContext = defaultSettingContext, snapshot: unknown = undefined): CheckedSetting {
  const bad = (problem: SettingProblem): CheckedSetting => ({ value: defaultFor(entry, context), problem })
  // `platforms`: the setting applies only there; anywhere else it reads as its default whatever is stored.
  if (entry.platforms.length > 0 && !entry.platforms.includes(settingPlatform(context.deviceClass))) return { value: defaultFor(entry, context), problem: null }
  // A custom setting's parser owns what a missing or null value means; every other type has the default.
  if (rawValue === undefined && entry.type !== 'custom') return { value: defaultFor(entry, context), problem: null }
  if (rawValue === null && entry.nullable && entry.type !== 'custom') return { value: null, problem: null }
  let raw = rawValue
  if (entry.normalize && entry.type !== 'custom') {
    const normalize = normalizers[entry.normalize]
    if (!normalize) throw new Error(`Setting "${entry.key}" names the normalizer "${entry.normalize}", which has no code.`)
    raw = normalize(raw)
    if (raw === null && entry.nullable) return { value: null, problem: null }
  }
  switch (entry.type) {
    case 'boolean': return typeof raw === 'boolean' ? { value: raw, problem: null } : bad('wrong-type')
    case 'text': return typeof raw === 'string' ? { value: raw, problem: null } : bad('wrong-type')
    case 'enum': return entry.options?.includes(raw as string | number) ? { value: raw, problem: null } : bad('unknown-option')
    case 'number':
    case 'integer': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return bad('wrong-type')
      const rounded = entry.type === 'integer' && entry.clamp ? Math.round(raw) : raw
      if (entry.type === 'integer' && !Number.isInteger(rounded)) return bad('wrong-type')
      const min = entry.min ?? -Infinity
      const max = entry.max ?? Infinity
      if (rounded >= min && rounded <= max) return { value: rounded, problem: null }
      return entry.clamp ? { value: Math.min(max, Math.max(min, rounded)), problem: null } : bad('out-of-range')
    }
    case 'list': {
      if (!Array.isArray(raw)) return bad('wrong-type')
      const fits = entry.itemType === 'number' ? (item: unknown) => typeof item === 'number' && Number.isFinite(item) : (item: unknown) => typeof item === 'string' && item.trim().length > 0
      return { value: raw.filter(fits), problem: null }
    }
    case 'map': {
      if (!isPlainObject(raw)) return bad('wrong-type')
      // A text list keeps its key and drops items that are not strings (a mixed list is not a wrong entry).
      if (entry.valueType === 'textList') {
        const kept = Object.entries(raw).filter(([name]) => name.trim().length > 0)
        return {
          value: Object.fromEntries(kept.map(([name, value]) => [name, Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []])),
          problem: null,
        }
      }
      const kept = Object.entries(raw).filter(([name, value]) => name.trim().length > 0 && entryValueFits(entry, value))
      return { value: Object.fromEntries(kept), problem: null }
    }
    case 'custom': {
      const parse = entry.parser ? settingParser(entry.parser) : undefined
      if (!parse) throw new Error(`Setting "${entry.key}" names the parser "${entry.parser}", which no module has registered.`)
      return { value: parse(raw, context, snapshot), problem: null }
    }
    default: throw new Error(`Setting "${entry.key}" has the unknown type "${entry.type}".`)
  }
}

function snapshotValue(snapshot: unknown, key: string): unknown {
  return isPlainObject(snapshot) ? snapshot[key] : undefined
}

/** The stored value of `key`, untouched. The key must be in the table. A caller that parses it with extra arguments uses this; every other read uses {@link readSetting}. */
export function readRawSetting(snapshot: unknown, key: SettingKey): unknown {
  settingEntry(key); return snapshotValue(snapshot, key)
}

/** The setting `key` in `snapshot` (the settings object as read from a file, or a change's `values`). Pure: main and the renderer both call it. */
export function readSetting<K extends SettingKey>(snapshot: unknown, key: K, context: SettingContext = defaultSettingContext): SettingValues[K] {
  return checkSettingValue(settingEntry(key), snapshotValue(snapshot, key), context, snapshot).value as SettingValues[K]
}

/** The setting's value from the raw value of its key (for a caller that already picked the key out). */
export function settingFromRaw<K extends SettingKey>(key: K, raw: unknown, context: SettingContext = defaultSettingContext): SettingValues[K] {
  return checkSettingValue(settingEntry(key), raw, context).value as SettingValues[K]
}

/** Like {@link readSetting}, with the problem a wrong stored value had (null when none). */
export function readSettingChecked(snapshot: unknown, key: SettingKey, context: SettingContext = defaultSettingContext): CheckedSetting {
  return checkSettingValue(settingEntry(key), snapshotValue(snapshot, key), context, snapshot)
}
