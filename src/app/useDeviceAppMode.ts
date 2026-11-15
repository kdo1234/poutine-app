import { useCallback, useState } from 'react'
import { deviceStorage, deviceStorageKeys } from '../services/deviceStore'

export type AppMode = 'basic' | 'advanced'

/** Basic or Advanced on this device. Never synced; an unknown stored value reads as basic. */
export function useDeviceAppMode(): [AppMode, (mode: AppMode) => void] {
  const [mode, setMode] = useState<AppMode>(() => (deviceStorage()?.getItem(deviceStorageKeys.appMode.name) === 'advanced' ? 'advanced' : 'basic'))
  const set = useCallback((next: AppMode) => {
    deviceStorage()?.setItem(deviceStorageKeys.appMode.name, next)
    setMode(next)
  }, [])
  return [mode, set]
}
