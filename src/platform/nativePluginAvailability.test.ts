// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativePlatformAvailable, isNativePluginAvailable } from './nativePluginAvailability'

// APP-3: one owner for "did the native host register this plugin?" — the
// capability report, the Capacitor adapter and native feature wrappers share it.
describe('isNativePluginAvailable', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reports what the Capacitor bridge says per plugin', () => {
    vi.stubGlobal('Capacitor', { isPluginAvailable: (name: string) => name === 'PoutineVault' })

    expect(isNativePluginAvailable('PoutineVault')).toBe(true)
    expect(isNativePluginAvailable('PoutineSpeech')).toBe(false)
  })

  it('is false with no Capacitor bridge (desktop, browser preview)', () => {
    vi.stubGlobal('Capacitor', undefined)

    expect(isNativePluginAvailable('PoutineVault')).toBe(false)
  })

  it('is false when the bridge cannot answer or throws', () => {
    vi.stubGlobal('Capacitor', {})
    expect(isNativePluginAvailable('PoutineVault')).toBe(false)

    vi.stubGlobal('Capacitor', { isPluginAvailable: () => { throw new Error('bridge gone') } })
    expect(isNativePluginAvailable('PoutineVault')).toBe(false)
  })
})

describe('isNativePlatformAvailable', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is the one Capacitor.isNativePlatform read', () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    expect(isNativePlatformAvailable()).toBe(true)
    vi.stubGlobal('Capacitor', { isNativePlatform: () => false })
    expect(isNativePlatformAvailable()).toBe(false)
    vi.stubGlobal('Capacitor', undefined)
    expect(isNativePlatformAvailable()).toBe(false)
  })
})
