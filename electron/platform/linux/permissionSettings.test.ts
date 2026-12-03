import { expect, it } from 'vitest'
import { linuxPermissionSettingsUrl } from './permissionSettings'

it('has no settings page for a permission', () => {
  expect(linuxPermissionSettingsUrl('microphone')).toBeNull()
  expect(linuxPermissionSettingsUrl('camera')).toBeNull()
})
