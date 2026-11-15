// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const lanSync = vi.hoisted(() => ({
  syncWithPeer: vi.fn(async () => ({ status: 'complete', conflicts: [] })),
  wakePeer: vi.fn(async () => ({ woke: true })),
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => (name === 'PoutineLanSync' ? lanSync : {})),
}))

// The real @capacitor/core installs a `Capacitor` bridge global; this fake iOS host
// registers every plugin (isNativePluginAvailable, APP-3, reads that bridge).
vi.stubGlobal('Capacitor', { isPluginAvailable: () => true })

import { CapacitorPlatformApi } from './capacitorPlatformApi'

describe('iOS LAN sync while backgrounded (L2)', () => {
  afterEach(() => { vi.clearAllMocks() })

  it('a manual "Sync Now" may finish in the background (BGContinuedProcessingTask); auto-sync does not ask', async () => {
    const api = new CapacitorPlatformApi()
    await api.lanSyncCommand({ id: 'm', command: 'sync', deviceId: 'mac' })
    expect(lanSync.syncWithPeer).toHaveBeenLastCalledWith({ deviceId: 'mac', continueInBackground: true })
    await api.lanSyncCommand({ id: 'a', command: 'sync', deviceId: 'mac', reason: 'auto' })
    expect(lanSync.syncWithPeer).toHaveBeenLastCalledWith({ deviceId: 'mac' })
  })

  it('wake_peer sends Wake-on-LAN through the native plugin and reports whether the Mac woke', async () => {
    const result = await new CapacitorPlatformApi().lanSyncCommand({ id: 'w', command: 'wake_peer', deviceId: 'mac' })
    expect(lanSync.wakePeer).toHaveBeenCalledWith({ deviceId: 'mac' })
    expect(result).toEqual({ ok: true, commandId: 'w', woke: true })
  })
})
