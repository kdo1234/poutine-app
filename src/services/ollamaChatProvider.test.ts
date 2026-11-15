import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { ollamaChatProvider, reasoningSummaryFromOllamaThinking } from './ollamaChatProvider'

describe('ollamaChatProvider', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('answers for ollama and is local', () => {
    expect(ollamaChatProvider.kinds).toEqual(['ollama'])
    expect(ollamaChatProvider.local).toBe(true)
  })

  it('completes with the message content', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      message: { content: 'Hello' },
      done: true,
      prompt_eval_count: 4,
      eval_count: 2,
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const reply = await ollamaChatProvider.complete({
      config: { provider: 'ollama', model: 'tiny', baseUrl: 'http://localhost:11434' } as ModelConfig,
      messages: [{ role: 'user', content: 'hi' }] as ChatMessage[],
    })
    expect(reply.content).toBe('Hello')
  })

  it('summarises thinking by its length, never its text', () => {
    expect(reasoningSummaryFromOllamaThinking('  step one  ')).toContain('Private reasoning length: 8 characters.')
    expect(reasoningSummaryFromOllamaThinking('   ')).toBeUndefined()
  })
})
