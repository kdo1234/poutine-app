import type { DeviceClass } from './deviceClass'

/**
 * UIDensity controls spacing, input heights, and field layout.
 *
 * The CSS layer reads --density-* custom properties set on the app-shell by
 * data-device-class. TypeScript density values are used when components need
 * to make conditional decisions (e.g., picker mode, textarea min-rows).
 */
export type UIDensity = 'dense' | 'medium' | 'comfy'

const densityByDeviceClass: Record<DeviceClass, UIDensity> = {
  mac: 'dense',
  windows: 'dense',
  linux: 'dense',
  ipad: 'medium',
  iphone: 'comfy',
}

export function densityForDeviceClass(deviceClass: DeviceClass): UIDensity {
  return densityByDeviceClass[deviceClass]
}
