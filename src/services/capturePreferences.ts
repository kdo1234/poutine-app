/**
 * The capture window's device-local choices (docs/camera-capture-ocr-design.md, "Settings"):
 * `capture.cameraId`, `capture.autoCapture` (default on), `capture.documentMode` (default on) and
 * `capture.dockSide` (default right). Never synced; a blocked storage reads as the defaults.
 */
import type { CaptureDockSide } from '../platform/captureIpcChannels'
import { deviceStorage, deviceStorageKeys } from './deviceStore'

export type CapturePreferences = { cameraId: string | null; autoCapture: boolean; documentMode: boolean; dockSide: CaptureDockSide }

function read(key: keyof typeof deviceStorageKeys): string | null {
  try {
    return deviceStorage()?.getItem(deviceStorageKeys[key].name) ?? null
  } catch {
    // best-effort: a local preference: storage unavailable reads as the default
    return null
  }
}

function write(key: keyof typeof deviceStorageKeys, value: string | null): void {
  try {
    const storage = deviceStorage()
    if (value === null) storage?.removeItem(deviceStorageKeys[key].name)
    else storage?.setItem(deviceStorageKeys[key].name, value)
  } catch {
    // best-effort: a local preference: storage unavailable, the choice lasts until the window closes
  }
}

export function loadCapturePreferences(): CapturePreferences {
  return {
    cameraId: read('captureCameraId') || null,
    autoCapture: read('captureAutoCapture') !== 'false',
    documentMode: read('captureDocumentMode') !== 'false',
    dockSide: read('captureDockSide') === 'left' ? 'left' : 'right',
  }
}

export function saveCapturePreference<K extends keyof CapturePreferences>(key: K, value: CapturePreferences[K]): void {
  const storeKey = { cameraId: 'captureCameraId', autoCapture: 'captureAutoCapture', documentMode: 'captureDocumentMode', dockSide: 'captureDockSide' } as const
  write(storeKey[key], value === null ? null : String(value))
}
