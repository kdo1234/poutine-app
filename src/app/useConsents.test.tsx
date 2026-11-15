import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import {
  askPeopleDirectoryConsent,
  peopleDirectoryConsented,
  resetConsentStoreForTests,
  revokePeopleDirectoryConsent,
  setBrowserHistoryConsent,
  setRemoteEmbeddingConsentHost,
} from '../services/consentStore'
import { useConsents } from './useConsents'
import { testPlatformApi } from '../test/testPlatformApi'

afterEach(() => {
  resetConsentStoreForTests()
})

function installPlatform(initial: Record<string, unknown> = {}, confirmed = true) {
  const settings: Record<string, unknown> = { ...initial }
  const api = {
    readAppSettings: vi.fn(async () => structuredClone(settings)),
    writeAppSettings: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(settings, patch)
      return { ok: true as const }
    }),
    writeAppSettingsEntries: vi.fn(async (key: string, change: { set?: Record<string, unknown>; remove?: string[] }) => {
      const map = { ...(settings[key] as Record<string, unknown> | undefined) }
      Object.assign(map, change.set ?? {})
      for (const entry of change.remove ?? []) delete map[entry]
      settings[key] = map
      return { ok: true as const }
    }),
    confirmDestructive: vi.fn(async () => ({ confirmed })),
  }
  initPlatformApi(testPlatformApi(api))
  return { api, settings }
}

describe('useConsents (R21 consent store)', () => {
  it('reads every consent once on first mount, each a no while unset', async () => {
    installPlatform({})
    const { result } = renderHook(() => useConsents())
    expect(result.current).toMatchObject({ browserHistory: false, remoteEmbeddingHost: null })
    await waitFor(() => expect(result.current.loaded).toBe(true))
    expect(result.current).toMatchObject({ browserHistory: false, remoteEmbeddingHost: null, peopleDirectory: {} })
  })

  it('picks up consents granted earlier from settings', async () => {
    installPlatform({ browserHistoryToolConsent: true, remoteEmbeddingConsentHost: 'mac-studio.local:11434' })
    const { result } = renderHook(() => useConsents())
    await waitFor(() => expect(result.current.browserHistory).toBe(true))
    expect(result.current.remoteEmbeddingHost).toBe('mac-studio.local:11434')
  })

  it('a write from one hook instance (the Settings checkbox) is seen immediately by another (the tool wiring) and stored', async () => {
    const { settings } = installPlatform({})
    const settingsCheckbox = renderHook(() => useConsents())
    const toolWiring = renderHook(() => useConsents())
    await waitFor(() => expect(settingsCheckbox.result.current.loaded).toBe(true))

    act(() => setBrowserHistoryConsent(true))
    act(() => setRemoteEmbeddingConsentHost('box:11434'))

    expect(settingsCheckbox.result.current.browserHistory).toBe(true)
    expect(toolWiring.result.current).toMatchObject({ browserHistory: true, remoteEmbeddingHost: 'box:11434' })
    await waitFor(() => expect(settings).toMatchObject({ browserHistoryToolConsent: true, remoteEmbeddingConsentHost: 'box:11434' }))

    act(() => setRemoteEmbeddingConsentHost(null))
    await waitFor(() => expect(settings.remoteEmbeddingConsentHost).toBeNull())
  })

  it('a people directory consent is asked with the owner words, stored per vault and origin, and revoked per vault', async () => {
    const { api, settings } = installPlatform({ peopleDirectoryConsentByVault: { home: ['https://h.example'] } })
    const origin = 'https://dir.example'
    expect(await peopleDirectoryConsented('work', origin)).toBe(false)

    expect(await askPeopleDirectoryConsent('work', origin)).toBe(true)
    expect(api.confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ title: 'Send email addresses to dir.example?', confirmTitle: 'Allow lookups' }))
    expect(settings.peopleDirectoryConsentByVault).toEqual({ home: ['https://h.example'], work: [origin] })
    expect(await peopleDirectoryConsented('work', origin)).toBe(true)
    expect(await peopleDirectoryConsented('work', 'https://other.example')).toBe(false)
    expect(await peopleDirectoryConsented('work', '')).toBe(false)

    await revokePeopleDirectoryConsent('work')
    expect(settings.peopleDirectoryConsentByVault).toEqual({ home: ['https://h.example'] })
    expect(await peopleDirectoryConsented('work', origin)).toBe(false)
  })

  it('a declined prompt stores nothing', async () => {
    const { settings } = installPlatform({}, false)
    expect(await askPeopleDirectoryConsent('work', 'https://dir.example')).toBe(false)
    expect(settings.peopleDirectoryConsentByVault).toBeUndefined()
  })
})
