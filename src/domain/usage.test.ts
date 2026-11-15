import { describe, expect, it } from 'vitest'
import { createUsageRecord } from './usage'

describe('usage accounting', () => {
  it('records token details and latency', () => {
    const record = createUsageRecord({
      provider: 'openai',
      model: 'gpt-4.1',
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 10,
      latencyMs: 340,
      prompt: 'hello',
      response: 'world',
      status: 'ok',
    })
    expect(record.id).toBeTruthy()
    expect(record.cachedTokens).toBe(10)
    expect(record.latencyMs).toBe(340)
  })
})
