import type { PermissionKind } from '../../../src/domain/permissions'

/**
 * Linux has no single settings page for these permissions. "Open Settings"
 * answers `no-settings-page` instead of an Apple URL.
 */
export function linuxPermissionSettingsUrl(_kind: PermissionKind): string | null {
  return null
}
