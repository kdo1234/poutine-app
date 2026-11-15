import { describe, expect, it } from 'vitest'
import { mapConcurrent } from './concurrentMap'

describe('mapConcurrent', () => {
  it('keeps item order and never runs more than the limit at once', async () => {
    let running = 0
    let peak = 0
    const results = await mapConcurrent([5, 1, 4, 2, 3], 2, async (value) => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, value))
      running -= 1
      return value * 10
    })
    expect(results).toEqual([50, 10, 40, 20, 30])
    expect(peak).toBe(2)
    expect(await mapConcurrent([], 64, async () => 1)).toEqual([])
  })

  it('rejects with the first failure and starts nothing after it', async () => {
    const started: number[] = []
    await expect(mapConcurrent([1, 2, 3, 4], 1, async (value) => {
      started.push(value)
      if (value === 2) throw new Error('stat failed')
      return value
    })).rejects.toThrow('stat failed')
    expect(started).toEqual([1, 2])
  })
})
