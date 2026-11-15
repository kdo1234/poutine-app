import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '../test/recordFixtures'
import { useRemoteOllamaModels } from './useRemoteOllamaModels'
import { pairedOllamaBaseUrl } from '../domain/pairedOllama'
import { initPlatformApi } from '../platform/platformApi'
import type { SyncEvent as LanSyncEvent } from '../platform/syncBridgeTypes'
import { wholeReplyRelay } from '../test/pairedOllamaRelayDouble'
import { testPlatformApi } from '../test/testPlatformApi'

afterEach(() => {
  initPlatformApi(null as never)
  vi.unstubAllGlobals()
})

/** A mobile build paired with `mac_alex`, whose shared Ollama lists one model. */
function pairedMobileHost() {
  vi.stubGlobal('__PLATFORM__', 'mobile')
  let emit: (event: LanSyncEvent) => void = () => undefined
  const pairedOllamaRequest = wholeReplyRelay(({ path }) => ({
    status: 200,
    body: JSON.stringify({ models: path === '/api/tags' ? [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }] : [] }),
  }))
  initPlatformApi(testPlatformApi({
    pairedOllamaRequest,
    listBluetoothPairedDevices: () => Promise.resolve([{ deviceId: 'mac_alex', isRevoked: false }] as never),
    onLanSyncEvent: (callback) => {
      emit = callback
      return () => undefined
    },
  }))
  const shared = (ollamaShared: boolean) => act(() => emit({ kind: 'peer_ollama', device: { id: 'mac_alex', name: 'Mac', ollamaShared } } as LanSyncEvent))
  return { pairedOllamaRequest, shared }
}

describe('useRemoteOllamaModels', () => {
  it('lists a paired Mac\'s models once it shares them, and drops them as soon as it stops', async () => {
    const host = pairedMobileHost()
    const { result } = renderHook(() => useRemoteOllamaModels())
    expect(result.current.remoteOllamaModels).toEqual([])
    host.shared(true)
    await waitFor(() => expect(result.current.remoteOllamaModels).toEqual([
      { provider: 'ollama', model: 'llama3.2:3b', baseUrl: pairedOllamaBaseUrl('mac_alex') },
    ]))
    host.shared(false)
    expect(result.current.remoteOllamaModels).toEqual([])
    expect(host.pairedOllamaRequest).toHaveBeenCalledTimes(2)
  })

  it('a slow earlier paired-device list does not replace a later one', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const first = deferred<Array<{ deviceId: string; isRevoked: boolean }>>()
    const second = deferred<Array<{ deviceId: string; isRevoked: boolean }>>()
    let calls = 0
    let emit: (event: LanSyncEvent) => void = () => undefined
    initPlatformApi(testPlatformApi({
      pairedOllamaRequest: wholeReplyRelay(() => ({
        status: 200,
        body: JSON.stringify({ models: [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }] }),
      })),
      listBluetoothPairedDevices: () => {
        calls += 1
        return (calls === 1 ? first.promise : second.promise) as never
      },
      onLanSyncEvent: (callback) => {
        emit = callback
        return () => undefined
      },
    }))
    const { result } = renderHook(() => useRemoteOllamaModels())
    await waitFor(() => expect(calls).toBe(1))
    act(() => emit({ kind: 'paired' } as LanSyncEvent))
    await waitFor(() => expect(calls).toBe(2))
    await act(async () => { second.resolve([{ deviceId: 'mac_alex', isRevoked: false }]) })
    act(() => emit({ kind: 'peer_ollama', device: { id: 'mac_alex', name: 'Mac', ollamaShared: true } } as LanSyncEvent))
    await waitFor(() => expect(result.current.remoteOllamaModels).toEqual([
      { provider: 'ollama', model: 'llama3.2:3b', baseUrl: pairedOllamaBaseUrl('mac_alex') },
    ]))
    await act(async () => { first.resolve([]) })
    expect(result.current.remoteOllamaModels).toEqual([
      { provider: 'ollama', model: 'llama3.2:3b', baseUrl: pairedOllamaBaseUrl('mac_alex') },
    ])
  })

  it('lists no paired Mac model while the switch is off, but still reports the devices', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    let emit: (event: LanSyncEvent) => void = () => undefined
    const pairedOllamaRequest = wholeReplyRelay(() => ({ status: 200, body: JSON.stringify({ models: [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }] }) }))
    initPlatformApi(testPlatformApi({
      pairedOllamaRequest,
      listBluetoothPairedDevices: async () => [{ deviceId: 'mac_alex', isRevoked: false, deviceName: 'Alex Mac' }] as never,
      onLanSyncEvent: (callback) => { emit = callback; return () => undefined },
    }))
    const { result } = renderHook(() => useRemoteOllamaModels(false))
    await waitFor(() => expect(result.current.pairedOllamaDevices).toEqual([{ deviceId: 'mac_alex', name: 'Alex Mac', sharing: false }]))
    act(() => emit({ kind: 'peer_ollama', device: { id: 'mac_alex', name: 'Mac', ollamaShared: true } } as LanSyncEvent))
    await waitFor(() => expect(result.current.pairedOllamaDevices[0]?.sharing).toBe(true))
    expect(result.current.remoteOllamaModels).toEqual([])
  })

  it('lists nothing on desktop', () => {
    const { result } = renderHook(() => useRemoteOllamaModels())
    expect(result.current).toEqual({ remoteOllamaModels: [], pairedMacModels: undefined, pairedOllamaDevices: [] })
  })
})
