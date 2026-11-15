import { changeEffects } from '../domain/settings/settingRegistries'
import { readSetting } from '../domain/settings/readSetting'
import { settingPatch } from '../domain/settings/settingPatch'
import { settingEntry } from '../domain/settings/settingsTable'
import type { SettingKey, SettingValues } from '../domain/settings/settingTypes'
import { createAppSettingStore, type AppSettingStore } from './appSettingStore'

// `set` is contravariant in the value, so one map cannot hold every `AppSettingStore<T>`. The object is the same one handed back.
const stores = new Map<SettingKey, object>()

/** The one shared store of setting `key` (load once, apply a change at once, follow other windows). Its side effect is the table's `onChange`. */
export function settingStore<K extends SettingKey>(key: K): AppSettingStore<SettingValues[K]> {
  const existing = stores.get(key)
  if (existing) return existing as AppSettingStore<SettingValues[K]>
  const onChangeName = settingEntry(key).ui.onChange
  const effect = onChangeName ? changeEffects[onChangeName] : undefined
  if (onChangeName && !effect) throw new Error(`Setting "${key}" names the effect "${onChangeName}", which has no code.`)
  const base = createAppSettingStore<SettingValues[K]>({ key, from: (settings) => readSetting(settings, key), onChange: effect })
  const store: AppSettingStore<SettingValues[K]> = {
    ...base,
    set(next) {
      const patch = settingPatch(key, next)
      base.set(readSetting(patch, key))
    },
  }
  stores.set(key, store)
  return store
}

/** Test-only: forgets every cached store. */
export function resetSettingStoresForTests(): void {
  for (const store of stores.values()) (store as AppSettingStore<SettingValues[SettingKey]>).resetForTests()
  stores.clear()
}
