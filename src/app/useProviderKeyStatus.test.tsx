import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { deleteApiKey, setApiKey } from '../services/apiKeys'
import { testPlatformApi } from '../test/testPlatformApi'
import { useProviderKeyStatus } from './useProviderKeyStatus'

function installKeys(store: Set<string>) {
  initPlatformApi(testPlatformApi({
    providerKeyStatus: vi.fn(async () => ({ anthropic: store.has('anthropic'), openai: false, openaiCompatible: false, azure: false })),
    setProviderKey: vi.fn(async (provider: string) => { store.add(provider); return { ok: true as const } }),
    deleteProviderKey: vi.fn(async (provider: string) => { store.delete(provider); return { ok: true as const } }),
  }))
}

describe('useProviderKeyStatus', () => {
  afterEach(() => { initPlatformApi(null as never) })

  it('re-reads when a key is saved or deleted, and when the window regains focus', async () => {
    const store = new Set<string>()
    installKeys(store)
    const { result } = renderHook(() => useProviderKeyStatus())
    await waitFor(() => expect(result.current).toMatchObject({ anthropic: false }))

    await act(async () => { await setApiKey('anthropic', 'sk-ant-secret') })
    await waitFor(() => expect(result.current).toMatchObject({ anthropic: true }))

    await act(async () => { await deleteApiKey('anthropic') })
    await waitFor(() => expect(result.current).toMatchObject({ anthropic: false }))

    store.add('anthropic')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(result.current).toMatchObject({ anthropic: true }))
  })
})
