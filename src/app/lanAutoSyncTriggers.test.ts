// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { LAN_SYNC_RETRY_MAX, lanRetryDelayMs } from './lanAutoSyncTriggers'

describe('lanRetryDelayMs', () => {
  it('backs off connectivity failures exponentially up to 15 s, plus up to 800 ms jitter', () => {
    expect([0, 1, 2, 3, 4].map((attempt) => lanRetryDelayMs(attempt, true, () => 0))).toEqual([1500, 3000, 6000, 12_000, 15_000])
    expect(lanRetryDelayMs(0, true, () => 0.999)).toBe(1500 + 799)
    expect(lanRetryDelayMs(9, true, () => 0.5)).toBe(15_000 + 400)
  })

  it('retries a sync-lock collision after 400–1600 ms regardless of attempt', () => {
    expect(lanRetryDelayMs(0, false, () => 0)).toBe(400)
    expect(lanRetryDelayMs(2, false, () => 0.999)).toBe(400 + 1198)
  })

  it('caps retries at three', () => {
    expect(LAN_SYNC_RETRY_MAX).toBe(3)
  })
})
