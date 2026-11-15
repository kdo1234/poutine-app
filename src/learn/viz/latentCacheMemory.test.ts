// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cacheMemory } from './latentCacheMemory'

describe('cacheMemory', () => {
  it('grows linearly with sequence length', () => {
    const at10 = cacheMemory(10, 4, 8, 16)
    const at20 = cacheMemory(20, 4, 8, 16)
    expect(at20.fullTotalBytes).toBeCloseTo(at10.fullTotalBytes * 2, 6)
    expect(at20.latentTotalBytes).toBeCloseTo(at10.latentTotalBytes * 2, 6)
  })

  it('the latent cache is much smaller per token than the full KV cache when latentDim is small', () => {
    const mem = cacheMemory(50, 4, 8, 16)
    expect(mem.latentBytesPerToken).toBeLessThan(mem.fullBytesPerToken)
    expect(mem.latentTotalBytes).toBeLessThan(mem.fullTotalBytes)
  })

  it('is 0 at sequence length 0', () => {
    const mem = cacheMemory(0, 4, 8, 16)
    expect(mem.fullTotalBytes).toBe(0)
    expect(mem.latentTotalBytes).toBe(0)
  })
})
