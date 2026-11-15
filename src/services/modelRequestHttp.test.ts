import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchServer, providerEndpoint } from './modelRequestHttp'

describe('providerEndpoint', () => {
  it('joins a provider base and a relative path with the URL API', () => {
    expect(providerEndpoint('https://api.anthropic.com', 'v1/messages')).toBe('https://api.anthropic.com/v1/messages')
    expect(providerEndpoint('https://api.openai.com/v1', 'chat/completions')).toBe('https://api.openai.com/v1/chat/completions')
    expect(providerEndpoint('http://127.0.0.1:11434/', 'api/embed')).toBe('http://127.0.0.1:11434/api/embed')
    expect(providerEndpoint('https://x.openai.azure.com/openai/deployments/dep', 'chat/completions', { 'api-version': '2024-10-21' })).toBe(
      'https://x.openai.azure.com/openai/deployments/dep/chat/completions?api-version=2024-10-21',
    )
    expect(providerEndpoint('poutine-paired-ollama://mac_alex', 'api/tags')).toBe('poutine-paired-ollama://mac_alex/api/tags')
  })
})

describe('fetchServer on iOS', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refuses plain http before any request, naming https', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('__PLATFORM__', 'mobile')
    await expect(fetchServer('http://192.168.1.4:11434/api/tags', undefined, 'Ollama', 'http://192.168.1.4:11434')).rejects.toThrow(/https:\/\//)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
