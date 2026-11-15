import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { configureLanSync } from './lanSyncAdapter'

afterEach(() => {
  vi.useRealTimers()
})

describe('configureLanSync', () => {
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
