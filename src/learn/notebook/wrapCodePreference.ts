import { useEffect, useState } from 'react'
import { dispatchTypedEvent } from '../../platform/dispatchTypedEvent'
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'

/**
 * "Wrap code" for notebook cells (PLAN.md §16.2 item 9): on (the default) wraps long lines; off
 * keeps one line per code line and scrolls sideways, easier to read on a phone. Remembered per
 * device; every open notebook and exercise cell follows the same setting.
 */
const EVENT = 'poutine:learn-wrap-code'

function loadWrapCode(): boolean {
  try {
    return deviceStorage()?.getItem(deviceStorageKeys.learnWrapCode.name) !== 'false'
  } catch {
    // best-effort: a local UI preference: storage unavailable reads as the default
    return true
  }
}

function saveWrapCode(wrap: boolean): void {
  try {
    deviceStorage()?.setItem(deviceStorageKeys.learnWrapCode.name, String(wrap))
  } catch {
    // best-effort: a local UI preference: storage unavailable, the setting lasts until reload
  }
  if (typeof window !== 'undefined') dispatchTypedEvent(EVENT, window, { detail: wrap })
}

export function useWrapCode(): [boolean, (wrap: boolean) => void] {
  const [wrap, setWrap] = useState(loadWrapCode)
  useEffect(() => {
    const onChange = (event: Event) => setWrap(Boolean((event as CustomEvent<boolean>).detail))
    window.addEventListener(EVENT, onChange)
    return () => window.removeEventListener(EVENT, onChange)
  }, [])
  return [wrap, saveWrapCode]
}
