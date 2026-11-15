// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  autoLanSyncEnabledFromAppSettings,
  autoLanSyncSettingsPatch,
  shouldAutoStartLanTransport,
} from './lanAutoSyncCoordinator'

describe('LAN auto-sync is on by default', () => {
  it('is on for a fresh install (no setting yet)', () => {
    expect(autoLanSyncEnabledFromAppSettings({})).toBe(true)
    expect(autoLanSyncEnabledFromAppSettings(null)).toBe(true)
  })

  it('respects the off switch, with no migration stamp (PROD-2)', () => {
    expect(autoLanSyncEnabledFromAppSettings({ autoLanSyncEnabled: false })).toBe(false)
    const patch = autoLanSyncSettingsPatch(false)
    expect(patch).toEqual({ autoLanSyncEnabled: false })
    expect(autoLanSyncEnabledFromAppSettings(patch)).toBe(false)
    expect(autoLanSyncEnabledFromAppSettings(autoLanSyncSettingsPatch(true))).toBe(true)
  })

  it('auto-starts the transport for primed devices or when a paired device exists (never prompts a non-LAN user)', () => {
    expect(shouldAutoStartLanTransport({ primed: false, autoEnabled: true, pairedDeviceCount: 0 })).toBe(false)
    expect(shouldAutoStartLanTransport({ primed: false, autoEnabled: true, pairedDeviceCount: 1 })).toBe(true)
    expect(shouldAutoStartLanTransport({ primed: true, autoEnabled: false, pairedDeviceCount: 0 })).toBe(true)
    expect(shouldAutoStartLanTransport({ primed: false, autoEnabled: false, pairedDeviceCount: 2 })).toBe(false)
  })
})
