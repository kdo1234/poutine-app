/**
 * "Open Settings" on a denied permission's notice (Z13): opens the System Settings pane where
 * that permission is turned back on, or on Windows the Settings privacy page (R21 W).
 */
import { permissionKinds, type PermissionKind } from '../src/domain/permissions'
import { linuxPermissionSettingsUrl } from './platform/linux/permissionSettings'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

const privacyPane = (anchor: string) => `x-apple.systempreferences:com.apple.preference.security?${anchor}`

/** The System Settings pane of each permission (the words in src/domain/permissions.ts name the same panes). */
const permissionSettingsUrls: Record<PermissionKind, string> = {
  microphone: privacyPane('Privacy_Microphone'),
  speech: privacyPane('Privacy_SpeechRecognition'),
  camera: privacyPane('Privacy_Camera'),
  biometrics: 'x-apple.systempreferences:com.apple.Touch-ID-Settings.extension',
  'local-network': privacyPane('Privacy_LocalNetwork'),
  bluetooth: privacyPane('Privacy_Bluetooth'),
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  location: privacyPane('Privacy_LocationServices'),
}

/** The Windows Settings page of each permission Windows gates per app; the others have none. */
const windowsPermissionSettingsUrls: Partial<Record<PermissionKind, string>> = {
  microphone: 'ms-settings:privacy-microphone',
  camera: 'ms-settings:privacy-webcam',
  location: 'ms-settings:privacy-location',
  notifications: 'ms-settings:notifications',
}

/** Where "Open Settings" goes for `kind` on this OS, or null when the OS has no such page. */
export function permissionSettingsUrl(kind: PermissionKind, platform: NodeJS.Platform): string | null {
  if (platform === 'win32') return windowsPermissionSettingsUrls[kind] ?? null
  if (platform === 'linux') return linuxPermissionSettingsUrl(kind)
  return permissionSettingsUrls[kind] ?? null
}

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export function registerPermissionSettingsIpc(ipc: IpcLike, deps: { openExternal: (url: string) => Promise<void>; platform: NodeJS.Platform }) {
  ipc.handle('permissions:openSettings', async (_event, permission) => {
    // The channel row's validator admits only a PermissionKind; a page that sends another is a bug.
    if (!(permissionKinds as readonly unknown[]).includes(permission)) throw new Error(`Unknown permission kind: ${String(permission)}.`)
    const url = permissionSettingsUrl(permission, deps.platform)
    if (!url) return { ok: false as const, reason: 'no-settings-page' as const }
    await deps.openExternal(url)
    return { ok: true as const }
  })
}
