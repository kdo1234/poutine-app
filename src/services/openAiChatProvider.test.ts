import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { openAiChatProvider } from './openAiChatProvider'

const messages = [{ role: 'user', content: 'hi' }] as ChatMessage[]

describe('openAiChatProvider', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('answers for OpenAI, Azure and compatible endpoints and is not local', () => {
    expect([...openAiChatProvider.kinds].sort()).toEqual(['azure', 'openai', 'openaiCompatible'])
    expect(openAiChatProvider.local).toBe(false)
  })

  it('completes with the reply text and the reported usage', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 7, completion_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const reply = await openAiChatProvider.complete({ config: { provider: 'openai', model: 'gpt-4.1' } as ModelConfig, messages, apiKey: 'k' })
    expect(reply).toMatchObject({ content: 'Hello', inputTokens: 7, outputTokens: 2 })
  })
})
