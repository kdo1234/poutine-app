import type { SettingKey, SettingValues } from '../domain/settings/settingTypes'
import { settingStore } from '../services/settingStore'
import { useAppSetting } from './useAppSetting'

/** Setting `key` as React state; the first mount reads it, a change anywhere applies at once. */
export function useSetting<K extends SettingKey>(key: K): SettingValues[K] {
  return useAppSetting(settingStore(key))
}
