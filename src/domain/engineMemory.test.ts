import { describe, expect, it } from 'vitest'
import { estimateLlmMemory, memoryFits } from './engineMemory'
import { engineMemoryMarginBytes, engineOverheadBytes } from './limits'

describe('LLM memory estimate', () => {
  it('adds weights, KV cache and overhead, and fits only with the margin left over', () => {
    const estimate = estimateLlmMemory({ weightsBytes: 100, kvBytesPerToken: 2, contextTokens: 10 })
    expect(estimate).toEqual({
      weightsBytes: 100,
      kvCacheBytes: 20,
      overheadBytes: engineOverheadBytes,
      totalBytes: 120 + engineOverheadBytes,
    })
    expect(memoryFits(estimate, estimate.totalBytes + engineMemoryMarginBytes)).toBe(true)
    expect(memoryFits(estimate, estimate.totalBytes + engineMemoryMarginBytes - 1)).toBe(false)
  })
})
