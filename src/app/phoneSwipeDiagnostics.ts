import { isDevBuildMode, buildInfo } from './buildInfo'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { deviceStorage, deviceStorageKeys } from '../services/deviceStore'
import { nowDate } from '../domain/dateKeys'

function phoneSwipeDiagnosticsEnabled() {
  try {
    return isDevBuildMode(buildInfo.mode)
      && deviceStorage()?.getItem(deviceStorageKeys.phoneSwipeDebug.name) === 'true'
  } catch {
    // best-effort: the swipe debug flag defaults off
    return false
  }
}

export function debugPhoneSwipe(event: string, details: Record<string, unknown> = {}) {
  if (!phoneSwipeDiagnosticsEnabled()) return
  const payload = {
    at: nowDate().toISOString(),
    ...details,
  }
  try {
    recordRuntimeDiagnostic({
      category: 'phone-swipe',
      event,
      details: payload,
    })
  } catch {
    // best-effort: diagnostics must never affect navigation
  }
}
