// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '../domain/types'
import type { ProviderRelayEvent } from '../platform/agentPlatformTypes'
import { deleteOllamaModel } from './ollamaModelManager'
import { listOllamaModels, ollamaChatProvider, unloadOllamaModel, warmOllamaModel } from './ollamaChatProvider'

const config = { provider: 'ollama', model: 'tiny', baseUrl: 'http://127.0.0.1:11434' } as ModelConfig
const encode = (text: string) => new TextEncoder().encode(text)

/** A desktop bridge whose relay answers each request path with the given NDJSON/JSON pieces. */
function installRelay(answers: Record<string, string[]>) {
  const listeners = new Set<(event: ProviderRelayEvent) => void>()
  const emit = (event: ProviderRelayEvent) => listeners.forEach((listener) => listener(event))
  const requests: Array<{ requestId: string; server: string; url: string; method: string; body?: string }> = []
  const api = {
    onLocalModelEvent: vi.fn((callback: (event: ProviderRelayEvent) => void) => { listeners.add(callback); return () => { listeners.delete(callback) } }),
    localModelRequestStart: vi.fn(async (request: (typeof requests)[number]) => {
      requests.push(request)
      const pieces = answers[new URL(request.url).pathname] ?? ['{}']
      setTimeout(() => {
        for (const piece of pieces) emit({ requestId: request.requestId, type: 'chunk', chunk: encode(piece) })
        emit({ requestId: request.requestId, type: 'end' })
      }, 0)
      return { ok: true as const, status: 200, statusText: 'OK', headers: {} }
    }),
    localModelRequestAbort: vi.fn(async () => ({ ok: true })),
  }
  vi.stubGlobal('poutine', api)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('the renderer must not fetch Ollama itself') }))
  return { api, requests }
}

describe('Ollama through the main-process relay', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('streams chat chunks in order and never fetches from the renderer', async () => {
    const { requests } = installRelay({ '/api/chat': [
      '{"message":{"content":"Hel"}}\n{"message":{"con',
      'tent":"lo"}}\n{"message":{"content":"!"},"done":true,"eval_count":3}\n',
    ] })
    const seen: string[] = []
    const stream = ollamaChatProvider.stream({ config, messages: [{ role: 'user', content: 'hi' }] as never })
    for (;;) {
      const next = await stream.next()
      if (next.done) { seen.push(`final:${next.value.content}`); break }
      seen.push(next.value.content)
    }
    expect(seen).toEqual(['Hel', 'Hello', 'Hello!', 'final:Hello!'])
    expect(requests.map((request) => [request.server, request.method, new URL(request.url).pathname])).toEqual([['ollama', 'POST', '/api/chat']])
  })

  it('reaches main with an abort when the chat is cancelled', async () => {
    const { api } = installRelay({ '/api/chat': ['{"message":{"content":"a"}}\n'] })
    api.localModelRequestStart.mockImplementationOnce(async () => ({ ok: true as const, status: 200, statusText: 'OK', headers: {} }))
    const controller = new AbortController()
    const stream = ollamaChatProvider.stream({ config, messages: [{ role: 'user', content: 'hi' }] as never, signal: controller.signal })
    const pending = stream.next()
    await vi.waitFor(() => expect(api.localModelRequestStart).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(api.localModelRequestAbort).toHaveBeenCalledWith(api.localModelRequestStart.mock.calls[0]?.[0].requestId)
  })

  it('lists, warms, unloads and deletes through the relay', async () => {
    const { requests } = installRelay({
      '/api/tags': ['{"models":[{"name":"tiny","size":5}]}'],
      '/api/ps': ['{"models":[{"name":"tiny"}]}'],
    })
    const inventory = await listOllamaModels('http://127.0.0.1:11434')
    expect(inventory.installed.map((model) => model.name)).toEqual(['tiny'])
    expect(inventory.loaded.map((model) => model.name)).toEqual(['tiny'])
    await warmOllamaModel(config)
    await unloadOllamaModel(config)
    await deleteOllamaModel('tiny', 'http://127.0.0.1:11434')
    const calls = requests.map((request) => `${request.method} ${new URL(request.url).pathname}`).sort()
    expect(calls).toEqual(['DELETE /api/delete', 'GET /api/ps', 'GET /api/tags', 'POST /api/chat', 'POST /api/generate'])
    expect(JSON.parse(requests.find((request) => request.url.endsWith('/api/generate'))?.body ?? '{}')).toMatchObject({ keep_alive: 0 })
  })
})
