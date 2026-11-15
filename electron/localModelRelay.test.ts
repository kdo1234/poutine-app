import { describe, expect, it, vi } from 'vitest'
import { createLocalModelRelay, localModelRequestRefusal, ollamaAllowedOrigins, registerLocalModelRelayIpc } from './localModelRelay'
import type { ProviderRelayEvent } from '../src/platform/agentPlatformTypes'
import { ipcChannels } from '../src/platform/ipcChannels'
import { validateIpcArgs } from '../src/platform/ipcContract'

const settings = { ollamaBaseUrl: 'http://127.0.0.1:11434' }
const ollamaChat = { requestId: 'r1', server: 'ollama' as const, url: 'http://127.0.0.1:11434/api/chat', method: 'POST' as const, headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: '{}' }

function streamingResponse(chunks: string[], init: ResponseInit = { status: 200 }) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), init)
}

function relayWith(fetch: (url: string, init: RequestInit) => Promise<Response>, mlx: string[] = []) {
  const events: ProviderRelayEvent[] = []
  const relay = createLocalModelRelay({ fetch, settings: async () => settings, mlxBaseUrls: async () => mlx })
  return { relay, events, target: { senderId: 1, send: (event: ProviderRelayEvent) => events.push(event) } }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('local model relay (Ollama and MLX calls run in main)', () => {
  it('validates the IPC arguments with the channel table', () => {
    const check = (...args: unknown[]) => validateIpcArgs(ipcChannels, 'ai:localModelRequestStart', args)
    expect(check(ollamaChat)).toEqual([ollamaChat])
    expect(() => check({ ...ollamaChat, server: 'other' })).toThrow()
    expect(() => check({ ...ollamaChat, method: 'PUT' })).toThrow()
    expect(() => check({ ...ollamaChat, extra: 1 })).toThrow()
    expect(() => validateIpcArgs(ipcChannels, 'ai:localModelRequestAbort', [5])).toThrow()
  })

  it('allows only the configured Ollama base URL on this Mac and approved LAN origins', () => {
    expect(ollamaAllowedOrigins(settings)).toEqual(['http://127.0.0.1:11434'])
    expect(ollamaAllowedOrigins({ ollamaBaseUrl: 'http://192.168.1.20:11434' })).toEqual([])
    expect(ollamaAllowedOrigins({ ollamaBaseUrl: 'http://192.168.1.20:11434', approvedConnectOrigins: ['http://192.168.1.20:11434'] })).toEqual(['http://192.168.1.20:11434'])
    expect(ollamaAllowedOrigins({ ollamaBaseUrl: 'https://evil.example' })).toEqual([])
  })

  it('refuses another host, another path, a wrong method and a query', () => {
    const allowed = ['http://127.0.0.1:11434']
    expect(localModelRequestRefusal(ollamaChat, allowed)).toBeNull()
    expect(localModelRequestRefusal({ ...ollamaChat, url: 'http://127.0.0.1:9999/api/chat' }, allowed)).toMatch(/set in Settings/)
    expect(localModelRequestRefusal({ ...ollamaChat, url: 'https://evil.example/api/chat' }, allowed)).toMatch(/set in Settings/)
    expect(localModelRequestRefusal({ ...ollamaChat, url: 'http://127.0.0.1:11434/api/pull' }, allowed)).toMatch(/not allowed/)
    expect(localModelRequestRefusal({ ...ollamaChat, method: 'GET' }, allowed)).toMatch(/not allowed/)
    expect(localModelRequestRefusal({ ...ollamaChat, url: 'http://127.0.0.1:11434/api/chat?x=1' }, allowed)).toMatch(/no query/)
    expect(localModelRequestRefusal({ ...ollamaChat, server: 'mlx' }, allowed)).toMatch(/not allowed/)
  })

  it('streams the answer in order, then ends, and forwards only content-type and accept', async () => {
    const fetch = vi.fn(async () => streamingResponse(['one\n', 'two\n', 'three\n']))
    const { relay, events, target } = relayWith(fetch)
    const head = await relay.start(target, ollamaChat)
    expect(head).toMatchObject({ ok: true, status: 200 })
    await settled()
    const decoder = new TextDecoder()
    expect(events.map((event) => (event.type === 'chunk' ? decoder.decode(event.chunk) : event.type))).toEqual(['one\n', 'two\n', 'three\n', 'end'])
    expect(fetch).toHaveBeenCalledWith(ollamaChat.url, expect.objectContaining({ method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'manual', body: '{}' }))
  })

  it('stops a running stream when the renderer aborts', async () => {
    let signal: AbortSignal | undefined
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined
      return new Response(new ReadableStream<Uint8Array>({ start() { /* never ends */ } }))
    })
    const { relay, events, target } = relayWith(fetch)
    await relay.start(target, ollamaChat)
    expect(relay.abort(1, 'r1')).toBe(true)
    await settled()
    expect(signal?.aborted).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'error', aborted: true })
    expect(relay.abort(1, 'r1')).toBe(false)
  })

  it('reports a refused target without sending, a connection failure and a redirect', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://evil.example' } }))
    const { relay, target } = relayWith(fetch)
    expect(await relay.start(target, { ...ollamaChat, url: 'http://evil.example/api/chat' })).toMatchObject({ ok: false, code: 'blocked' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await relay.start(target, ollamaChat)).toMatchObject({ ok: false, code: 'connection' })
    const down = relayWith(async () => { throw new Error('ECONNREFUSED') })
    expect(await down.relay.start(down.target, ollamaChat)).toEqual({ ok: false, code: 'connection', error: 'ECONNREFUSED' })
  })

  it('sends MLX only to a leased server', async () => {
    const mlx = { requestId: 'm1', server: 'mlx' as const, url: 'http://127.0.0.1:50000/v1/chat/completions', method: 'POST' as const, body: '{}' }
    const none = relayWith(async () => streamingResponse(['x']))
    expect(await none.relay.start(none.target, mlx)).toMatchObject({ ok: false, code: 'blocked' })
    const leased = relayWith(async () => streamingResponse(['x']), ['http://127.0.0.1:50000'])
    expect(await leased.relay.start(leased.target, mlx)).toMatchObject({ ok: true })
  })

  it('registers start and abort on the typed channels', async () => {
    const handlers = new Map<string, (event: { sender: { id: number; isDestroyed(): boolean; send: ReturnType<typeof vi.fn> } }, ...args: unknown[]) => unknown>()
    registerLocalModelRelayIpc({ handle: (channel: string, handler: never) => { handlers.set(channel, handler) } } as never, relayWith(async () => streamingResponse(['a'])).relay)
    expect([...handlers.keys()].sort()).toEqual(['ai:localModelRequestAbort', 'ai:localModelRequestStart'])
    const sender = { id: 1, isDestroyed: () => false, send: vi.fn() }
    expect(await handlers.get('ai:localModelRequestStart')?.({ sender }, ollamaChat)).toMatchObject({ ok: true })
    await settled()
    expect(sender.send).toHaveBeenCalledWith('ai:localModelEvent', expect.objectContaining({ requestId: 'r1' }))
    expect(await handlers.get('ai:localModelRequestAbort')?.({ sender }, 'nope')).toEqual({ ok: false, reason: 'not-running' })
  })
})
