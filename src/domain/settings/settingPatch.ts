import { checkSettingValue } from './readSetting'
import { defaultSettingContext, type SettingContext } from './settingContext'
import { settingEntry, settingsTable } from './settingsTable'
import type { SettingKey, SettingValues } from './settingTypes'

export type SettingCaller = 'renderer' | 'main'
export type SettingEntriesChange = { set?: Record<string, unknown>; remove?: string[]; add?: Record<string, number> }

/** A refused settings write. Callers read `code` and do not have to name this class (W6b). */
export class SettingWriteRefused extends Error {
  readonly code: string = 'setting-write-refused'
}

/** May `caller` write an entry with this `writer`? `native` entries (Swift owns them) are never written from TypeScript. */
export function mayWriteEntry(entry: { readonly writer: string }, caller: SettingCaller): boolean {
  if (entry.writer === 'renderer') return true
  return entry.writer === 'main' && caller === 'main'
}

/** May `caller` write `key`? */
export function mayWriteSetting(key: string, caller: SettingCaller): boolean {
  const entry = settingsTable.settings[key]
  return entry !== undefined && mayWriteEntry(entry, caller)
}

function assertMayWrite(key: string, caller: SettingCaller): void {
  if (!settingsTable.settings[key]) throw new SettingWriteRefused(`"${key}" is not a setting.`)
  if (!mayWriteSetting(key, caller)) throw new SettingWriteRefused(`"${key}" is not written by the ${caller}.`)
}

/** The patch that sets `key` to `value`, the value as the reader would return it (clamped, normalized). Refuses a wrong value. */
export function settingPatch<K extends SettingKey>(key: K, value: SettingValues[K], caller: SettingCaller = 'renderer', context: SettingContext = defaultSettingContext): Record<string, unknown> {
  assertMayWrite(key, caller)
  const entry = settingEntry(key)
  if (entry.writeMode !== 'whole') throw new SettingWriteRefused(`"${key}" is written entry by entry.`)
  const checked = checkSettingValue(entry, value, context)
  if (checked.problem) throw new SettingWriteRefused(`"${key}" cannot hold that value (${checked.problem}).`)
  return { [key]: checked.value }
}

/** `change` checked for the entries or counter setting `key`; a value that does not fit its entry type is refused. */
export function settingEntriesChange(key: SettingKey, change: SettingEntriesChange, caller: SettingCaller = 'renderer', context: SettingContext = defaultSettingContext): SettingEntriesChange {
  assertMayWrite(key, caller)
  const entry = settingEntry(key)
  if (entry.writeMode === 'whole') throw new SettingWriteRefused(`"${key}" is written whole.`)
  if (change.add && entry.writeMode !== 'add') throw new SettingWriteRefused(`"${key}" takes no additions.`)
  if (change.set && entry.type === 'map') {
    const checked = checkSettingValue(entry, change.set, context)
    if (Object.keys(checked.value as Record<string, unknown>).length !== Object.keys(change.set).length) throw new SettingWriteRefused(`"${key}" cannot hold one of those entries.`)
  }
  return change
}

/** The patch that removes a removable setting, stored as null. */
export function settingRemovalPatch(key: SettingKey, caller: SettingCaller = 'renderer'): Record<string, null> {
  assertMayWrite(key, caller)
  const entry = settingEntry(key)
  if (!entry.removable) throw new SettingWriteRefused(`"${key}" cannot be removed.`)
  return { [key]: null }
}

/** The keys of `patch` the table gives to main or to Swift: a renderer must not write them. */
export function nonRendererKeysIn(patch: Record<string, unknown>): string[] {
  return Object.keys(patch).filter((key) => settingsTable.settings[key] !== undefined && !mayWriteSetting(key, 'renderer'))
}

/** `settings` without the keys `entries` gives to main or to Swift: what the iOS renderer path writes. Keys not in `entries` are kept. */
export function withoutNonRendererKeys(settings: Record<string, unknown>, entries: Readonly<Record<string, { readonly writer: string }>> = settingsTable.settings): Record<string, unknown> {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => {
    const entry = entries[key]
    return entry === undefined || mayWriteEntry(entry, 'renderer')
  }))
}
