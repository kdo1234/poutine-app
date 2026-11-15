// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyRemoteOllamaSyncEvent,
  listRemoteOllamaModels,
  pairedRemoteOllamaPeers,
  type RemoteOllamaPeer,
  pairedOllamaDeviceRows,
} from './remoteOllamaModels'
import { initPlatformApi } from '../platform/platformApi'
import type { SyncEvent } from '../platform/syncBridgeTypes'
import { testPlatformApi } from '../test/testPlatformApi'
import { wholeReplyRelay } from '../test/pairedOllamaRelayDouble'
import type { PairedOllamaRelayRequest } from '../platform/platformApiTypes'

const macPeer: RemoteOllamaPeer = { deviceId: 'mac_alex' }
const macBaseUrl = 'poutine-paired-ollama://mac_alex'

const lostEvent: SyncEvent = { kind: 'device_lost', device: { id: 'mac_alex', name: 'x' } }

function sharedEvent(ollamaShared: boolean, id = 'mac_alex'): SyncEvent {
  return { kind: 'peer_ollama', device: { id, name: id, ollamaShared } }
}

function installRelay(answer: (request: PairedOllamaRelayRequest) => { status: number; body: string }) {
  const pairedOllamaRequest = wholeReplyRelay(answer)
  initPlatformApi(testPlatformApi({ pairedOllamaRequest }))
  return pairedOllamaRequest
}

afterEach(() => {
  initPlatformApi(null as never)
  vi.unstubAllGlobals()
})

describe('applyRemoteOllamaSyncEvent', () => {
  it('tracks a paired peer whose signed heads say it shares Ollama', () => {
    expect(applyRemoteOllamaSyncEvent({}, sharedEvent(true))).toEqual({ mac_alex: macPeer })
  })

  it('returns the same reference when nothing changed', () => {
    const initial = { mac_alex: macPeer }
    expect(applyRemoteOllamaSyncEvent(initial, sharedEvent(true))).toBe(initial)
    expect(applyRemoteOllamaSyncEvent(initial, { kind: 'progress' })).toBe(initial)
    expect(applyRemoteOllamaSyncEvent({}, sharedEvent(false))).toEqual({})
  })

  it.each([
    ['the Mac stops sharing', sharedEvent(false)],
    ['the Mac leaves the network', lostEvent],
  ])('withdraws the peer when %s', (_label, event) => {
    expect(applyRemoteOllamaSyncEvent({ mac_alex: macPeer }, event)).toEqual({})
  })

  it('ignores a Bonjour device_found (nothing about Ollama is advertised)', () => {
    expect(applyRemoteOllamaSyncEvent({}, { kind: 'device_found', device: { id: 'mac_alex', name: 'Mac' } })).toEqual({})
  })
})

describe('pairedRemoteOllamaPeers', () => {
  it('only offers PAIRED, non-revoked peers', () => {
    const peers = { mac_alex: macPeer, mac_stranger: { deviceId: 'mac_stranger' }, mac_revoked: { deviceId: 'mac_revoked' } }
    const trusted = pairedRemoteOllamaPeers(peers, [
      { deviceId: 'mac_alex', isRevoked: false },
      { deviceId: 'mac_revoked', isRevoked: true },
    ])
    expect(trusted).toEqual([macPeer])
  })

  it('returns nothing when no peer is paired', () => {
    expect(pairedRemoteOllamaPeers({ mac_alex: macPeer }, [])).toEqual([])
  })
})

describe('listRemoteOllamaModels', () => {
  it('lists the paired Mac\'s models through the encrypted relay, never over HTTP', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const relay = installRelay(({ path }) => (path === '/api/tags'
      ? { status: 200, body: JSON.stringify({ models: [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }, { name: 'qwen2.5:32b', model: 'qwen2.5:32b' }] }) }
      : { status: 200, body: JSON.stringify({ models: [] }) }))
    const models = await listRemoteOllamaModels([macPeer])
    expect(models).toEqual([
      { provider: 'ollama', model: 'llama3.2:3b', baseUrl: macBaseUrl },
      { provider: 'ollama', model: 'qwen2.5:32b', baseUrl: macBaseUrl },
    ])
    expect(relay).toHaveBeenCalledWith({ requestId: expect.any(String), deviceId: 'mac_alex', method: 'GET', path: '/api/tags' }, expect.any(Function))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('skips a peer that does not answer (or refuses) instead of failing the whole listing', async () => {
    installRelay(({ deviceId, path }) => {
      if (deviceId === 'mac_down') throw new Error('not reachable')
      if (deviceId === 'mac_off') return { status: 403, body: JSON.stringify({ error: 'Ollama sharing is off on this device.' }) }
      return path === '/api/tags'
        ? { status: 200, body: JSON.stringify({ models: [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }] }) }
        : { status: 200, body: JSON.stringify({ models: [] }) }
    })
    const models = await listRemoteOllamaModels([{ deviceId: 'mac_down' }, { deviceId: 'mac_off' }, macPeer])
    expect(models).toEqual([{ provider: 'ollama', model: 'llama3.2:3b', baseUrl: macBaseUrl }])
  })
})

describe('pairedOllamaDeviceRows', () => {
  it('lists non-revoked paired devices by name with whether each shares', () => {
    expect(pairedOllamaDeviceRows(
      { mac_b: { deviceId: 'mac_b' } },
      [{ deviceId: 'mac_b', isRevoked: false, deviceName: 'Studio' }, { deviceId: 'mac_a', isRevoked: false }, { deviceId: 'mac_gone', isRevoked: true, deviceName: 'Old' }],
    )).toEqual([
      { deviceId: 'mac_a', name: 'Paired device', sharing: false },
      { deviceId: 'mac_b', name: 'Studio', sharing: true },
    ])
  })
})
