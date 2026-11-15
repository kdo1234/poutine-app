import { useEffect, useSyncExternalStore } from 'react'
import type { AppSettingStore } from '../services/appSettingStore'

/** A device-local app setting's store as React state; the first mount reads the setting. */
export function useAppSetting<T>(store: AppSettingStore<T>): T {
  const value = useSyncExternalStore(store.subscribe, store.get)
  useEffect(() => { void store.load() }, [store])
  return value
}
