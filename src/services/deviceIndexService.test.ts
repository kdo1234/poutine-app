import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { ServicePortLike } from './readModel/client/indexWireProtocol'
import { awaitDeviceIndexWrites, deviceIndexTransport, resetDeviceIndexTransportForTests } from './deviceIndexService'

/** A platform whose device index says one write is indexed at `indexVersion` 3. */
function platformWithIndexedWrite() {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const port: ServicePortLike = {
    postMessage: () => undefined,
    addEventListener: (_type, listener) => { listeners.add(listener) },
    removeEventListener: (_type, listener) => { listeners.delete(listener) },
    close: () => undefined,
  }
  const api = {
    openIndexServicePort: () => port,
    indexServiceVaultReady: vi.fn(),
    indexServiceIndexed: vi.fn(async () => ({ vaultId: 'vault_a', indexVersion: 3, changed: 1 })),
  } as unknown as PlatformApi
  const broadcast = () => { for (const listener of [...listeners]) listener({ data: { type: 'changed', vaultId: 'vault_a', indexVersion: 3, changed: [{ kind: 'task' }], source: 'queue' } }) }
  return { api, broadcast }
}

describe('read-your-writes on the device index', () => {
  afterEach(() => {
    vi.useRealTimers()
    resetDeviceIndexTransportForTests()
  })

  it('waits for the write\'s change broadcast on a client that was connected before it', async () => {
    const { api, broadcast } = platformWithIndexedWrite()
    deviceIndexTransport(api)
    let done = false
    const waiting = awaitDeviceIndexWrites('/vault', api).then(() => { done = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).toBe(false)
    broadcast()
    await waiting
    expect(done).toBe(true)
  })

  it('does not wait on a client that connects only after the write (its broadcast went before it subscribed)', async () => {
    vi.useFakeTimers()
    const { api } = platformWithIndexedWrite()
    let done = false
    const waiting = awaitDeviceIndexWrites('/vault', api).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(10)
    expect(done).toBe(true)
    await waiting
  })

  it('reports whether the wait succeeded: a failed or unknown answer is not indexed', async () => {
    const { api, broadcast } = platformWithIndexedWrite()
    deviceIndexTransport(api)
    const waiting = awaitDeviceIndexWrites('/vault', api)
    broadcast()
    await expect(waiting).resolves.toBe(true)

    const failing = { ...api, indexServiceIndexed: vi.fn(async () => { throw new Error('index service exited') }) } as unknown as PlatformApi
    await expect(awaitDeviceIndexWrites('/vault', failing)).resolves.toBe(false)
    const unknownVault = { ...api, indexServiceIndexed: vi.fn(async () => null) } as unknown as PlatformApi
    await expect(awaitDeviceIndexWrites('/vault', unknownVault)).resolves.toBe(false)
  })

  it('resolves false when the write\'s broadcast never arrives (the wait timed out): read-your-writes is not confirmed', async () => {
    vi.useFakeTimers()
    const { api } = platformWithIndexedWrite()
    deviceIndexTransport(api)
    const waiting = awaitDeviceIndexWrites('/vault', api)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(waiting).resolves.toBe(false)
  })
})
