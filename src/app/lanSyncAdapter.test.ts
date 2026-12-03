import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { registerDeviceClassReader, setDeviceClass } from './deviceClass'
import { configureLanSync } from './lanSyncAdapter'

// As app boot does: the platform gate then reads the device class set below.
registerDeviceClassReader()

afterEach(() => {
  vi.useRealTimers()
  setDeviceClass('mac')
})

describe('configureLanSync', () => {
  // Remote Sync's commands name no vault: main fills in the one this call gave it for the window.
  it.each(['mac', 'windows', 'linux'] as const)('tells main the window\'s vault on %s, where Remote Sync runs', (deviceClass) => {
    setDeviceClass(deviceClass)
    const lanSyncConfigure = vi.fn(async () => ({ ok: true }))
    initPlatformApi({ lanSyncConfigure } as unknown as PlatformApi)
    configureLanSync({ deviceId: 'device-1', repoPath: '/vault' })
    expect(lanSyncConfigure).toHaveBeenCalledWith({ deviceId: 'device-1', repoPath: '/vault' })
  })

  it.each([
    ['retries a vault the window has not mounted yet (the boot race)', [{ ok: false, reason: 'not-mounted' }, { ok: true }], 2],
    ['sends once when the helper takes the config', [{ ok: true }], 1],
    ['does not retry a rejected configure', [new Error('Path is outside the trusted vault roots.')], 1],
  ] as const)('%s', async (_case, answers, calls) => {
    vi.useFakeTimers()
    const queue: ReadonlyArray<{ ok: boolean; reason?: string } | Error> = [...answers]
    let next = 0
    const lanSyncConfigure = vi.fn(async () => {
      const answer = queue[Math.min(next++, queue.length - 1)]
      if (answer instanceof Error) throw answer
      return answer
    })
    initPlatformApi({ lanSyncConfigure } as unknown as PlatformApi)
    configureLanSync({ deviceId: 'mac-1', repoPath: '/vault' })
    await vi.runAllTimersAsync()
    expect(lanSyncConfigure).toHaveBeenCalledTimes(calls)
    expect(lanSyncConfigure).toHaveBeenCalledWith({ deviceId: 'mac-1', repoPath: '/vault' })
  })
})
