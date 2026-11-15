import { describe, expect, it } from 'vitest'
import { anthropicCacheTokens, anthropicUsageReportsCache } from './anthropicTokenUsage'

describe('anthropicCacheTokens', () => {
  it('adds cache reads and cache writes, and treats a missing bucket as zero', () => {
    expect(anthropicCacheTokens(undefined)).toBe(0)
    expect(anthropicCacheTokens({})).toBe(0)
    expect(anthropicCacheTokens({ cache_read_input_tokens: 5 })).toBe(5)
    expect(anthropicCacheTokens({ cache_creation_input_tokens: 9 })).toBe(9)
    expect(anthropicCacheTokens({ cache_read_input_tokens: 5, cache_creation_input_tokens: 9 })).toBe(14)
    expect(anthropicCacheTokens({ cache_read_input_tokens: Number.NaN, cache_creation_input_tokens: 3 })).toBe(3)
  })

  it('reports a cache field only when the provider sent one', () => {
    expect(anthropicUsageReportsCache(undefined)).toBe(false)
    expect(anthropicUsageReportsCache({ input_tokens: 4 } as { cache_read_input_tokens?: number })).toBe(false)
    expect(anthropicUsageReportsCache({ cache_creation_input_tokens: 0 })).toBe(true)
    expect(anthropicUsageReportsCache({ cache_read_input_tokens: 2 })).toBe(true)
  })
})
