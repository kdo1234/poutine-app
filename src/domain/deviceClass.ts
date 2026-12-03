/** Host class. Detection stays in `src/app/deviceClass.ts`; these predicates only name a class. */
export type DeviceClass = 'mac' | 'windows' | 'linux' | 'ipad' | 'iphone'

export function isMacDeviceClass(kind: DeviceClass) {
  return kind === 'mac'
}

export function isWindowsDeviceClass(kind: DeviceClass) {
  return kind === 'windows'
}

export function isLinuxDeviceClass(kind: DeviceClass) {
  return kind === 'linux'
}

/** A desktop host (Mac, Windows, or Linux): pointer and keyboard, many columns, no touch tray. */
export function isDesktopDeviceClass(kind: DeviceClass) {
  return isMacDeviceClass(kind) || isWindowsDeviceClass(kind) || isLinuxDeviceClass(kind)
}

export function isPhoneDeviceClass(kind: DeviceClass) {
  return kind === 'iphone'
}

export function isIPadDeviceClass(kind: DeviceClass) {
  return kind === 'ipad'
}

export function isMobileDeviceClass(kind: DeviceClass) {
  return !isDesktopDeviceClass(kind)
}
