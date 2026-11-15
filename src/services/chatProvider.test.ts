import { describe, expect, it } from 'vitest'
import type { AiResponse } from '../domain/aiResponse'
import type { ModelConfig } from '../domain/types'
import { chatProviderFor, drainChatStream, registerChatProvider, type ChatProvider, type ChatRequest } from './chatProvider'

function reply(content: string): AiResponse {
  return { content, inputTokens: 1, outputTokens: content.length, latencyMs: 0 } as AiResponse
}

function fakeProvider(kinds: ChatProvider['kinds'], parts: string[]): ChatProvider {
  return {
    kinds,
    local: true,
    complete: async () => reply(parts.join('')),
    async *stream() {
      let text = ''
      for (const part of parts) {
        text += part
        if (text.length < parts.join('').length) yield reply(text)
      }
      return reply(text)
    },
  }
}

const request = (kind: ModelConfig['provider']): ChatRequest => ({
  config: { provider: kind, model: 'm' } as ModelConfig,
  messages: [{ role: 'user', content: 'hi' } as ChatRequest['messages'][number]],
})

describe('chat provider contract', () => {
  it('routes each registered kind to its adapter and removes it on unregister', () => {
    const provider = fakeProvider(['ollama', 'mlx'], ['a'])
    const unregister = registerChatProvider(provider)
    expect(chatProviderFor('ollama')).toBe(provider)
    expect(chatProviderFor('mlx')).toBe(provider)
    unregister()
    expect(() => chatProviderFor('ollama')).toThrow('No chat provider is registered for ollama.')
  })

  it('a later adapter replaces an earlier one and the earlier unregister leaves it', () => {
    const first = fakeProvider(['openai'], ['a'])
    const second = fakeProvider(['openai'], ['b'])
    const removeFirst = registerChatProvider(first)
    const removeSecond = registerChatProvider(second)
    removeFirst()
    expect(chatProviderFor('openai')).toBe(second)
    removeSecond()
  })

  it('yields cumulative events and returns the final one', async () => {
    const provider = fakeProvider(['azure'], ['Hel', 'lo'])
    const seen: string[] = []
    const stream = provider.stream(request('azure'))
    let next = await stream.next()
    while (!next.done) {
      seen.push(next.value.content)
      next = await stream.next()
    }
    expect(seen).toEqual(['Hel'])
    expect(next.value.content).toBe('Hello')
    expect((await drainChatStream(provider.stream(request('azure')))).content).toBe('Hello')
  })
})
