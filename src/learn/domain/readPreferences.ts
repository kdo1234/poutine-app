/**
 * Per-device Read-tab preferences (PLAN.md §16.1 item 1): whether worked examples reveal one
 * step at a time (the default) or show every step at once. Storage failures fall back to the default.
 */
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'

export function loadStepwise(): boolean {
  try {
    return deviceStorage()?.getItem(deviceStorageKeys.learnStepwise.name) !== 'false'
  } catch {
    // best-effort: a local UI preference: storage unavailable reads as the default
    return true
  }
}

export function saveStepwise(stepwise: boolean): void {
  try {
    deviceStorage()?.setItem(deviceStorageKeys.learnStepwise.name, String(stepwise))
  } catch {
    // best-effort: a local UI preference: storage unavailable, the choice lasts until reload
  }
}
