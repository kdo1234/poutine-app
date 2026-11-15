import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOllamaLlmEngine } from './ollamaLlmEngine'
import { scalarText } from '../../domain/scalarText'

function ndjson(lines: unknown[]) {
  return new Response(lines.map((line) => JSON.stringify(line)).join('\n') + '\n', { status: 200 })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

describe('createOllamaLlmEngine', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is local for a loopback base URL and non-local for a remote one', () => {
    expect(createOllamaLlmEngine().local).toBe(true)
    expect(createOllamaLlmEngine({ baseUrl: () => 'http://192.168.1.20:11434' }).local).toBe(false)
  })

  it('reports availability from the installed model list', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      if (scalarText(url).endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'granite4.2:8b' }, { name: 'nomic-embed-text:latest' }] })
      if (scalarText(url).endsWith('/api/ps')) return jsonResponse({ models: [] })
      throw new Error(`unexpected url ${scalarText(url)}`)
    }))
    const engine = createOllamaLlmEngine()
    await expect(engine.availability('granite4.2:8b')).resolves.toEqual({ state: 'ready' })
    await expect(engine.availability('nomic-embed-text')).resolves.toEqual({ state: 'ready' })
    await expect(engine.availability('not-installed:1b')).resolves.toEqual({ state: 'needsDownload' })
  })

  it('reports unavailable when Ollama is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const engine = createOllamaLlmEngine()
    const availability = await engine.availability()
    expect(availability.state).toBe('unavailable')
    expect(availability.reason).toMatch(/fetch failed/)
  })

  it('streams growing events then a final event with usage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ndjson([
      { message: { content: 'Hel' }, done: false },
      { message: { content: 'lo' }, done: false },
      { message: {}, done: true, prompt_eval_count: 3, eval_count: 2 },
    ])))
    const engine = createOllamaLlmEngine()
    const stream = engine.stream([{ role: 'user', content: 'hi' }], { modelId: 'granite4.2:8b' })
    const contents: string[] = []
    while (true) {
      const next = await stream.next()
      if (next.done) {
        expect(next.value).toMatchObject({ content: 'Hello', inputTokens: 3, outputTokens: 2 })
        break
      }
      contents.push(next.value.content)
    }
    expect(contents.slice(0, 2)).toEqual(['Hel', 'Hello'])
  })

  it('prepare does not warm a catalog model that exceeds installed RAM', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { systemMemoryBytes: () => 8 * 1024 ** 3 },
    })
    try {
      const engine = createOllamaLlmEngine()
      await expect(engine.prepare('nemotron3:33b')).rejects.toThrow(/enough memory/i)
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(window, 'poutine')
    }
  })

  it('prepare warms the model and unload(modelId) unloads just that model', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      if (scalarText(url).endsWith('/api/chat')) return jsonResponse({ done: true })
      if (scalarText(url).endsWith('/api/generate')) return jsonResponse({ done: true })
      throw new Error(`unexpected url ${scalarText(url)}`)
    })
    vi.stubGlobal('fetch', fetch)
    const engine = createOllamaLlmEngine()
    await engine.prepare('granite4.2:8b')
    await engine.unload('granite4.2:8b')
    const bodies = fetch.mock.calls.map((call) => JSON.parse(scalarText(call[1]?.body)))
    expect(bodies[0]).toMatchObject({ model: 'granite4.2:8b', keep_alive: expect.anything() })
    expect(bodies[1]).toMatchObject({ model: 'granite4.2:8b', keep_alive: 0 })
  })

  it('unload() with no modelId unloads every currently loaded model', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      if (scalarText(url).endsWith('/api/tags')) return jsonResponse({ models: [] })
      if (scalarText(url).endsWith('/api/ps')) return jsonResponse({ models: [{ name: 'a' }, { name: 'b' }] })
      if (scalarText(url).endsWith('/api/generate')) return jsonResponse({ done: true })
      throw new Error(`unexpected url ${scalarText(url)}`)
    })
    vi.stubGlobal('fetch', fetch)
    const engine = createOllamaLlmEngine()
    await engine.unload()
    const unloadCalls = fetch.mock.calls.filter((call) => scalarText(call[0]).endsWith('/api/generate'))
    const models = unloadCalls.map((call) => JSON.parse(scalarText(call[1]?.body)).model)
    expect(models.sort()).toEqual(['a', 'b'])
  })

  it('estimateMemory reads the on-device model catalog', () => {
    const engine = createOllamaLlmEngine()
    expect(engine.estimateMemory('does-not-exist:1b', 8192)).toBeNull()
  })
})
