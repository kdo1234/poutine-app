import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { anthropicChatProvider } from './anthropicChatProvider'

describe('anthropicChatProvider', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('answers for anthropic and is not local', () => {
    expect(anthropicChatProvider.kinds).toEqual(['anthropic'])
    expect(anthropicChatProvider.local).toBe(false)
  })

  it('completes with the text blocks and the reported usage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'Hello' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 5, output_tokens: 3 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const reply = await anthropicChatProvider.complete({
      config: { provider: 'anthropic', model: 'claude-test' } as ModelConfig,
      messages: [{ role: 'user', content: 'hi' }] as ChatMessage[],
      apiKey: 'k',
    })
    expect(reply).toMatchObject({ content: 'Hello', inputTokens: 5, outputTokens: 3 })
  })
})
