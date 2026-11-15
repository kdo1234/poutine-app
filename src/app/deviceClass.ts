import { navigatorPlatform } from '../../electron/platform/host'
import { setPlatformDeviceClassReader } from '../platform/platformApi'
import type { DeviceClass } from '../domain/deviceClass'
import { isMobileBuild as mobileBuildFlag } from '../domain/mobileBuild'

export type { DeviceClass }
export {
  isDesktopDeviceClass,
  isIPadDeviceClass,
  isMacDeviceClass,
  isMobileDeviceClass,
  isPhoneDeviceClass,
  isWindowsDeviceClass,
} from '../domain/deviceClass'

let _deviceClass: DeviceClass | undefined

export function isMobileBuild() {
  return mobileBuildFlag()
}

/** True when the desktop renderer runs on Windows (the navigator platform string; the Mac build never matches). */
function desktopHostIsWindows(): boolean {
  return /^Win/i.test(navigatorPlatform())
}

/** Returns the current device class. Cached after first call. */
export function getDeviceClass(): DeviceClass {
  if (_deviceClass) return _deviceClass
  if (typeof window === 'undefined') return 'mac'
  // __PLATFORM__ is injected by the Vite build config
  if (!isMobileBuild()) {
    _deviceClass = desktopHostIsWindows() ? 'windows' : 'mac'
    return _deviceClass
  }
  // Approximate iPad detection via screen dimensions.
  // Overridden by setDeviceClass() once native getDeviceKind() resolves.
  const minDim = Math.min(window.screen.width, window.screen.height)
  _deviceClass = minDim >= 768 ? 'ipad' : 'iphone'
  return _deviceClass
}

let _deviceClassKnown = false
const _deviceClassWaiters = new Set<(deviceClass: DeviceClass) => void>()

/** Called once on boot with the native device kind from PoutineVaultPlugin. */
export function setDeviceClass(kind: DeviceClass) {
  _deviceClass = kind
  _deviceClassKnown = true
  for (const settle of _deviceClassWaiters) settle(kind)
  _deviceClassWaiters.clear()
}

/** How long a mobile caller waits for native getDeviceKind() before trusting the screen heuristic. */
export const deviceClassKnownTimeoutMs = 5000

/**
 * Resolves with the device class once it is authoritative: immediately off
 * mobile, otherwise when native getDeviceKind() lands via setDeviceClass().
 * The screen heuristic in getDeviceClass() can misclassify (an iPad mini is
 * 744 pt wide), so per-device decisions that get persisted — the on-device
 * model default — must wait for this. Falls back to the heuristic after
 * `timeoutMs` so a missing native answer never blocks boot.
 */
export function knownDeviceClass(timeoutMs = deviceClassKnownTimeoutMs): Promise<DeviceClass> {
  if (_deviceClassKnown && _deviceClass) return Promise.resolve(_deviceClass)
  if (typeof window === 'undefined' || !isMobileBuild()) return Promise.resolve(getDeviceClass())
  return new Promise((resolve) => {
    const settle = (deviceClass: DeviceClass) => {
      window.clearTimeout(timer)
      _deviceClassWaiters.delete(settle)
      resolve(deviceClass)
    }
    const timer = window.setTimeout(() => settle(getDeviceClass()), timeoutMs)
    _deviceClassWaiters.add(settle)
  })
}

/** Boot registers the reader platformApi uses for its capability table (src/main.tsx, before any platform call). */
export function registerDeviceClassReader() {
  setPlatformDeviceClassReader(getDeviceClass)
}
