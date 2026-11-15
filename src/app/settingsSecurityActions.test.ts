import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { useTestDeviceClass } from '../test/deviceClassForTest'
import { testPlatformApi } from '../test/testPlatformApi'
import { makeSettingsSecurityActions } from './settingsSecurityActions'

afterEach(() => {
  useTestDeviceClass('mac')
  initPlatformApi(testPlatformApi())
})

describe('makeSettingsSecurityActions', () => {
  it('does not call fileVault methods when the capability is off', async () => {
    useTestDeviceClass('iphone')
    const securityPosture = vi.fn(async () => ({ ok: false as const, reason: 'posture-failed' as const }))
    const openFileVaultSettings = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ securityPosture, openFileVaultSettings }))

    const actions = makeSettingsSecurityActions()

    expect(actions).toEqual({})
    expect(securityPosture).not.toHaveBeenCalled()
    expect(openFileVaultSettings).not.toHaveBeenCalled()
  })

  it('calls the posture probe when fileVault is on', async () => {
    useTestDeviceClass('mac')
    const securityPosture = vi.fn(async () => ({ ok: false as const, reason: 'posture-failed' as const }))
    initPlatformApi(testPlatformApi({ securityPosture }))

    const posture = await makeSettingsSecurityActions().onGetSecurityPosture?.()

    expect(posture).toEqual({ ok: false, reason: 'posture-failed' })
    expect(securityPosture).toHaveBeenCalledOnce()
  })
})
