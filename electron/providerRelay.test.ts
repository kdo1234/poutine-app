import { describe, expect, it, vi } from 'vitest'
import {
  configuredProviderBaseUrls,
  configuredProviderOrigins,
  createProviderRelay,
  providerRequestUrlAllowed,
  registerProviderRelayIpc,
  type ProviderRelayEvent,
} from './providerRelay'
import { ipcChannels } from '../src/platform/ipcChannels'
import { validateIpcArgs } from '../src/platform/ipcContract'
import { startRedirectServers } from './testFixtures/redirectServers'
import { at } from '../src/test/at';

function streamingResponse(chunks: string[], init: ResponseInit = { status: 200, headers: { 'content-type': 'text/event-stream' } }) {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, init)
}

function sink() {
  const events: ProviderRelayEvent[] = []
  return { events, target: { senderId: 1, send: (event: ProviderRelayEvent) => events.push(event) } }
}

function bodyText(events: ProviderRelayEvent[]) {
  const decoder = new TextDecoder()
  return events.filter((event) => event.type === 'chunk').map((event) => decoder.decode((event as { chunk: Uint8Array }).chunk)).join('')
}

const anthropicRequest = {
  requestId: 'req-1',
  provider: 'anthropic' as const,
  url: 'https://api.anthropic.com/v1/messages',
  method: 'POST' as const,
  headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
  body: '{"model":"claude"}',
}

describe('provider relay (model calls with keys run in main)', () => {
  it('allows only each provider\'s own endpoints', () => {
    expect(providerRequestUrlAllowed('anthropic', 'https://api.anthropic.com/v1/messages')).toBe(true)
    expect(providerRequestUrlAllowed('anthropic', 'https://evil.example/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('anthropic', 'http://api.anthropic.com/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('anthropic', 'https://api.anthropic.com.evil.example/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('anthropic', 'http://localhost:8080/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('anthropic', 'http://127.0.0.1:8080/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('anthropic', 'http://127.0.0.1:8080/v1/messages', ['http://127.0.0.1:8080'])).toBe(true)
    expect(providerRequestUrlAllowed('openai', 'https://api.openai.com/v1/chat/completions')).toBe(true)
    expect(providerRequestUrlAllowed('openai', 'https://api.anthropic.com/v1/messages')).toBe(false)
    expect(providerRequestUrlAllowed('azure', 'https://myres.openai.azure.com/openai/deployments/gpt/chat/completions?api-version=2024-10-21')).toBe(true)
    expect(providerRequestUrlAllowed('azure', 'https://myres.evil.example/openai/deployments/gpt/chat/completions')).toBe(false)
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://localhost:4000/chat/completions')).toBe(false)
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://127.0.0.1:4000/v1/chat/completions')).toBe(false)
    expect(providerRequestUrlAllowed('openaiCompatible', 'https://attacker.example/chat/completions')).toBe(false)
    expect(providerRequestUrlAllowed('ollama' as never, 'http://localhost:11434/api/chat')).toBe(false)
  })

  it('allows the exact origin the user configured for the provider, and nothing else', () => {
    const configured = ['https://endpoint.example.com']
    expect(providerRequestUrlAllowed('openaiCompatible', 'https://endpoint.example.com/v1/chat/completions', configured)).toBe(true)
    expect(providerRequestUrlAllowed('openaiCompatible', 'https://other.example.com/v1/chat/completions', configured)).toBe(false)
    expect(providerRequestUrlAllowed('openaiCompatible', 'https://endpoint.example.com:8443/v1/chat/completions', configured)).toBe(false)
    expect(providerRequestUrlAllowed('openai', 'https://endpoint.example.com/v1/chat/completions', [])).toBe(false)
    expect(providerRequestUrlAllowed('azure', 'https://gateway.corp.example/openai/deployments/d/chat/completions', ['https://gateway.corp.example'])).toBe(true)
  })

  it('requires https for configured origins on public hosts but allows private-LAN http', () => {
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://endpoint.example.com/chat/completions', ['http://endpoint.example.com'])).toBe(false)
    expect(providerRequestUrlAllowed('openai', 'http://8.8.8.8:4000/v1/chat/completions', ['http://8.8.8.8:4000'])).toBe(false)
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://192.168.1.20:4000/chat/completions', ['http://192.168.1.20:4000'])).toBe(true)
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://10.0.0.5:4000/chat/completions', ['http://10.0.0.5:4000'])).toBe(true)
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://studio.local:4000/chat/completions', ['http://studio.local:4000'])).toBe(true)
    // Private-LAN http still has to be the configured origin.
    expect(providerRequestUrlAllowed('openaiCompatible', 'http://192.168.1.21:4000/chat/completions', ['http://192.168.1.20:4000'])).toBe(false)
  })

  it('collects configured base-URL origins per provider from app settings', () => {
    const settings = {
      selectedModel: { provider: 'openaiCompatible', model: 'claude', baseUrl: 'https://endpoint.example.com/v1/' },
      scheduleModels: [{ provider: 'azure', model: 'gpt', baseUrl: 'https://res.openai.azure.com/openai/deployments/gpt' }],
      nested: { byVault: { v1: { model: { provider: 'openaiCompatible', model: 'x', baseUrl: 'http://192.168.1.20:4000' } } } },
      ollamaBaseUrl: 'http://192.168.1.30:11434',
      junk: { provider: 'openaiCompatible', baseUrl: 'not a url' },
    }
    expect(configuredProviderOrigins(settings, 'openaiCompatible').sort()).toEqual(['http://192.168.1.20:4000', 'https://endpoint.example.com'])
    expect(configuredProviderOrigins(settings, 'azure')).toEqual(['https://res.openai.azure.com'])
    expect(configuredProviderOrigins(settings, 'openai')).toEqual([])
    expect(configuredProviderBaseUrls(settings, 'azure')).toEqual(['https://res.openai.azure.com/openai/deployments/gpt'])
  })

  it('lets start() reach a remote origin only when main approves it for the key', async () => {
    const fetch = vi.fn(async () => streamingResponse(['{}']))
    const approveOrigin = vi.fn(async (_provider: string, origin: string) => origin === 'https://endpoint.example.com')
    const relay = createProviderRelay({ getKey: async () => 'k', fetch, approveOrigin })
    const request = { requestId: 'l', provider: 'openaiCompatible' as const, method: 'POST' as const, headers: {}, body: '{}' }
    await expect(relay.start(sink().target, { ...request, url: 'https://endpoint.example.com/v1/chat/completions' })).resolves.toMatchObject({ ok: true })
    await expect(relay.start(sink().target, { ...request, url: 'https://evil.example/v1/chat/completions' })).resolves.toMatchObject({ ok: false, code: 'blocked' })
    // Plain http to a public host is refused before main is even asked.
    await expect(relay.start(sink().target, { ...request, url: 'http://endpoint.example.com/v1/chat/completions' })).resolves.toMatchObject({ ok: false, code: 'blocked' })
    expect(approveOrigin).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('injects the stored key in main, drops renderer auth headers, and streams the body back', async () => {
    const fetch = vi.fn(async () => streamingResponse(['data: a\n\n', 'data: b\n\n']))
    const getKey = vi.fn(async () => 'sk-ant-from-main')
    const relay = createProviderRelay({ getKey, fetch })
    const { events, target } = sink()

    const head = await relay.start(target, {
      ...anthropicRequest,
      headers: { ...anthropicRequest.headers, 'x-api-key': 'renderer-value', authorization: 'Bearer renderer', 'anthropic-dangerous-direct-browser-access': 'true' },
    })

    expect(head).toMatchObject({ ok: true, status: 200 })
    expect(getKey).toHaveBeenCalledWith('anthropic')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    const headers = init.headers as Record<string, string>
    expect(headers['x-api-key']).toBe('sk-ant-from-main')
    expect(headers.authorization).toBeUndefined()
    expect(headers['anthropic-dangerous-direct-browser-access']).toBeUndefined()
    expect(headers['anthropic-version']).toBe('2023-06-01')
    expect(init.body).toBe('{"model":"claude"}')
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('end'))
    expect(bodyText(events)).toBe('data: a\n\ndata: b\n\n')
    expect(events.every((event) => event.requestId === 'req-1')).toBe(true)
  })

  it('uses bearer auth for OpenAI and an OpenAI-compatible endpoint, and api-key for Azure', async () => {
    const fetch = vi.fn(async () => streamingResponse(['{}']))
    const relay = createProviderRelay({ getKey: async (provider) => `key-${provider}`, fetch })
    await relay.start(sink().target, { requestId: 'o', provider: 'openai', url: 'https://api.openai.com/v1/chat/completions', method: 'POST', headers: {}, body: '{}' })
    await relay.start(sink().target, { requestId: 'a', provider: 'azure', url: 'https://r.openai.azure.com/openai/deployments/d/chat/completions?api-version=1', method: 'POST', headers: {}, body: '{}' })
    const calls = fetch.mock.calls as unknown as Array<[string, RequestInit]>
    expect((at(calls, 0)[1].headers as Record<string, string>).authorization).toBe('Bearer key-openai')
    expect((at(calls, 1)[1].headers as Record<string, string>)['api-key']).toBe('key-azure')
  })

  it('refuses a disallowed URL without reading the key or making a request', async () => {
    const fetch = vi.fn(async () => streamingResponse([]))
    const getKey = vi.fn(async () => 'sk-ant-from-main')
    const relay = createProviderRelay({ getKey, fetch })
    const head = await relay.start(sink().target, { ...anthropicRequest, url: 'https://attacker.example/v1/messages' })
    expect(head).toMatchObject({ ok: false, code: 'blocked' })
    expect(getKey).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reports a missing Anthropic key with the settings hint', async () => {
    const fetch = vi.fn(async () => streamingResponse([]))
    const relay = createProviderRelay({ getKey: async () => null, fetch })
    const head = await relay.start(sink().target, anthropicRequest)
    expect(head).toMatchObject({ ok: false, code: 'missing-key' })
    expect((head as { error: string }).error).toContain('Anthropic API key is not set')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a missing OpenAI or Azure key and still sends an OpenAI-compatible endpoint without one once main approves the origin', async () => {
    const fetch = vi.fn(async () => streamingResponse([]))
    const approveOrigin = vi.fn(async () => true)
    const relay = createProviderRelay({ getKey: async () => null, fetch, approveOrigin })
    const openai = await relay.start(sink().target, { requestId: 'o', provider: 'openai', url: 'https://api.openai.com/v1/chat/completions', method: 'POST', headers: {}, body: '{}' })
    const azure = await relay.start(sink().target, { requestId: 'a', provider: 'azure', url: 'https://r.openai.azure.com/openai/deployments/d/chat/completions?api-version=1', method: 'POST', headers: {}, body: '{}' })
    expect(openai).toMatchObject({ ok: false, code: 'missing-key' })
    expect((openai as { error: string }).error).toContain('OpenAI API key is not set')
    expect(azure).toMatchObject({ ok: false, code: 'missing-key' })
    expect((azure as { error: string }).error).toContain('Azure OpenAI API key is not set')
    expect(fetch).not.toHaveBeenCalled()

    const openaiCompatible = await relay.start(sink().target, { requestId: 'l', provider: 'openaiCompatible', url: 'http://localhost:4000/chat/completions', method: 'POST', headers: {}, body: '{}' })
    expect(openaiCompatible).toMatchObject({ ok: true })
    expect(approveOrigin).toHaveBeenCalledTimes(1)
    expect(approveOrigin).toHaveBeenCalledWith('openaiCompatible', 'http://localhost:4000')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not send a provider key to a loopback port unless main approves that origin', async () => {
    const fetch = vi.fn(async () => streamingResponse(['{}']))
    const bare = createProviderRelay({ getKey: async () => 'sk-secret', fetch })
    const blocked = await bare.start(sink().target, { ...anthropicRequest, requestId: 'loop', url: 'http://127.0.0.1:8080/v1/messages' })
    expect(blocked).toMatchObject({ ok: false, code: 'blocked' })
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(blocked)).not.toContain('sk-secret')

    const approveOrigin = vi.fn(async () => false)
    const asking = createProviderRelay({ getKey: async () => 'sk-secret', fetch, approveOrigin })
    const refused = await asking.start(sink().target, { ...anthropicRequest, requestId: 'ask', url: 'http://localhost:8080/v1/messages' })
    expect(refused).toMatchObject({ ok: false, code: 'blocked' })
    expect(approveOrigin).toHaveBeenCalledWith('anthropic', 'http://localhost:8080')
    expect(fetch).not.toHaveBeenCalled()

    approveOrigin.mockResolvedValueOnce(true)
    const allowed = await asking.start(sink().target, { ...anthropicRequest, requestId: 'yes', url: 'http://127.0.0.1:4000/v1/messages' })
    expect(allowed).toMatchObject({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports connection failures and key-store errors without leaking the key', async () => {
    const relay = createProviderRelay({ getKey: async () => 'sk-secret', fetch: vi.fn(async () => { throw new TypeError('fetch failed') }) })
    const head = await relay.start(sink().target, anthropicRequest)
    expect(head).toMatchObject({ ok: false, code: 'connection', error: 'fetch failed' })
    expect(JSON.stringify(head)).not.toContain('sk-secret')

    const locked = createProviderRelay({ getKey: async () => { throw new Error('Keychain denied') }, fetch: vi.fn() })
    await expect(locked.start(sink().target, anthropicRequest)).resolves.toMatchObject({ ok: false, code: 'key-unavailable', error: 'Keychain denied' })
  })

  it('aborts an in-flight request for the same sender only', async () => {
    let capturedSignal: AbortSignal | undefined
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      capturedSignal = init.signal ?? undefined
      return new Response(new ReadableStream({ start() { /* never closes */ } }), { status: 200 })
    })
    const relay = createProviderRelay({ getKey: async () => 'k', fetch })
    const { events, target } = sink()
    await relay.start(target, anthropicRequest)
    expect(relay.abort(2, 'req-1')).toBe(false)
    expect(capturedSignal?.aborted).toBe(false)
    expect(relay.abort(1, 'req-1')).toBe(true)
    expect(capturedSignal?.aborted).toBe(true)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error', aborted: true }))
  })

  it('registers only the relay start/abort/key-test channels', () => {
    const handle = vi.fn()
    registerProviderRelayIpc({ handle }, createProviderRelay({ getKey: async () => null, fetch: vi.fn() }))
    expect(handle.mock.calls.map((call) => call[0]).sort()).toEqual(['ai:providerKeyTest', 'ai:providerRequestAbort', 'ai:providerRequestStart'])
  })

  it('tests a key in main: one GET with the stored key, and a typed result that never carries it', async () => {
    const secret = 'sk-SECRET-KEY'
    const respond = (status: number) => vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status }))
    for (const [status, expected] of [[200, { kind: 'ok' }], [401, { kind: 'badKey', status: 401 }], [403, { kind: 'badKey', status: 403 }], [500, { kind: 'unreachable', reason: 'The provider answered with status 500.' }]] as const) {
      const fetch = respond(status)
      const relay = createProviderRelay({ getKey: async () => secret, fetch })
      const result = await relay.testKey('anthropic')
      expect(result).toEqual(expected)
      expect(JSON.stringify(result)).not.toContain(secret)
      const [url, init] = fetch.mock.calls[0]!
      expect(url).toBe('https://api.anthropic.com/v1/models?limit=1')
      expect(url).not.toContain(secret)
      expect(init.method).toBe('GET')
      expect(init.redirect).toBe('manual')
      expect(init.headers).toMatchObject({ 'x-api-key': secret, 'anthropic-version': '2023-06-01' })
    }
  })

  it('reports an unreachable provider, a missing key, a missing endpoint and a refused destination as unreachable without sending the key', async () => {
    const down = createProviderRelay({ getKey: async () => 'sk-SECRET', fetch: vi.fn(async () => { throw new Error('connect ECONNREFUSED') }) })
    expect(await down.testKey('openai')).toEqual({ kind: 'unreachable', reason: 'connect ECONNREFUSED' })
    const fetch = vi.fn()
    const noKey = createProviderRelay({ getKey: async () => null, fetch })
    expect(await noKey.testKey('openai')).toMatchObject({ kind: 'unreachable' })
    const noEndpoint = createProviderRelay({ getKey: async () => 'sk-SECRET', fetch, configuredBaseUrls: async () => [] })
    expect(await noEndpoint.testKey('openaiCompatible')).toMatchObject({ kind: 'unreachable', reason: expect.stringContaining('endpoint') })
    const refused = createProviderRelay({ getKey: async () => 'sk-SECRET', fetch, configuredBaseUrls: async () => ['https://endpoint.example.com/v1'], approveOrigin: async () => false })
    expect(await refused.testKey('openaiCompatible')).toMatchObject({ kind: 'unreachable' })
    expect(await refused.testKey('nonsense')).toMatchObject({ kind: 'unreachable' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('validates the key-test channel: exactly one string, the provider name, and nothing that could carry a key or URL', () => {
    expect(validateIpcArgs(ipcChannels, 'ai:providerKeyTest', ['openai'])).toEqual(['openai'])
    expect(() => validateIpcArgs(ipcChannels, 'ai:providerKeyTest', [])).toThrow()
    expect(() => validateIpcArgs(ipcChannels, 'ai:providerKeyTest', [{ url: 'x' }])).toThrow()
    expect(() => validateIpcArgs(ipcChannels, 'ai:providerKeyTest', ['openai', 'sk-extra'])).toThrow()
  })

  it('tests an OpenAI-compatible key against the configured base URL once main approves it', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
    const approveOrigin = vi.fn(async () => true)
    const relay = createProviderRelay({ getKey: async () => 'sk-SECRET', fetch, approveOrigin, configuredBaseUrls: async () => ['https://endpoint.example.com/v1/'] })
    expect(await relay.testKey('openaiCompatible')).toEqual({ kind: 'ok' })
    expect(fetch.mock.calls[0]![0]).toBe('https://endpoint.example.com/v1/models')
    expect(fetch.mock.calls[0]![1].headers).toMatchObject({ authorization: 'Bearer sk-SECRET' })
  })
})

describe('provider relay redirects (SEC-4)', () => {
  it('does not follow a redirect, so a keyed header never reaches the redirect target', async () => {
    const servers = await startRedirectServers()
    try {
      for (const provider of ['anthropic', 'azure', 'openai'] as const) {
        const relay = createProviderRelay({ getKey: async () => `key-${provider}-SECRET`, approveOrigin: async () => true, fetch })
        const head = await relay.start(sink().target, { requestId: provider, provider, url: `${servers.redirectorOrigin}/v1/messages`, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        expect(head, provider).toMatchObject({ ok: false, code: 'connection' })
        expect((head as { error: string }).error).toMatch(/redirect/iu)
        expect(JSON.stringify(head)).not.toContain('SECRET')
      }
      expect(servers.received).toEqual([])
    } finally {
      await servers.close()
    }
  })
})
