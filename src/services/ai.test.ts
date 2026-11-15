import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AiContextWindowError,
  AiProviderError,
  ModelNotFoundError,
  ModelNotInstalledError,
  defaultOllamaBaseUrl,
  embedOllamaTexts,
  listOllamaModels,
  ollamaEmbeddingModelNames,
  mobileMlxMinimumAvailableMemoryBytes,
  mobileMlxMinimumAvailableMemoryBytesFor,
  mobileMlxGenerationDefaults,
  modelForLocalSettings,
  modelWithEffectiveOllamaBaseUrl,
  normalizedOllamaBaseUrl,
  ollamaOptionPresets,
  runModel,
  streamModel,
  unloadOllamaModel,
  warmOllamaModel,
} from './ai'
import type { ChatMessage } from '../domain/types'
import { pairedOllamaBaseUrl } from '../domain/pairedOllama'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { wholeReplyRelay } from '../test/pairedOllamaRelayDouble'
import { defaultProviderRetryPolicy, setProviderRetryPolicy } from '../domain/httpRetry'
import { noteHostPower, resetPowerSourceForTests } from '../domain/powerState'
import { enableOllamaResidencyGuard } from './ollamaResidency'
import { at } from '../test/at';
import { at as itemAt } from '../test/at';
import { scalarText } from '../domain/scalarText'

const capacitorMocks = vi.hoisted(() => ({
  runPrompt: vi.fn(),
  snapshotMemory: vi.fn(),
}))

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineMLX: {
    runPrompt: capacitorMocks.runPrompt,
  },
  PoutineDiagnostics: {
    snapshotMemory: capacitorMocks.snapshotMemory,
  },
}))

const baseMessage: ChatMessage = {
  id: 'msg_00000001',
  role: 'user',
  content: 'Summarize this.',
  createdAt: new Date().toISOString(),
}

function mockFetchWithJson(body: unknown) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void input
    void init
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('runModel attachments', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('includes text attachments in OpenAI-compatible chat messages', async () => {
    const fetch = mockFetchWithJson({
      choices: [{ message: { content: 'done' } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    })

    await runModel({ provider: 'openai', model: 'gpt-4.1' }, [{
      ...baseMessage,
      attachments: [{
        sourceId: 'attachment_notes', fileName: 'notes.md',
        name: 'notes.md',
        type: 'source',
        contentType: 'text/markdown',
        text: '<attachment name="notes.md">\n# Notes\n</attachment>',
      }],
    }], 'test-key')

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.messages[0]).toEqual({
      role: 'user',
      content: 'Summarize this.\n\n<attachment name="notes.md">\n# Notes\n</attachment>',
    })
  })

  it('sends image attachments as OpenAI-compatible image parts', async () => {
    const fetch = mockFetchWithJson({
      choices: [{ message: { content: 'done' } }],
    })

    await runModel({ provider: 'openaiCompatible', model: 'vision-model', baseUrl: 'http://localhost:4000/v1' }, [{
      ...baseMessage,
      attachments: [{
        sourceId: 'attachment_photo', fileName: 'photo.png',
        name: 'photo.png',
        type: 'image',
        contentType: 'image/png',
        image: 'data:image/png;base64,abc123',
      }],
    }])

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.messages[0].content).toEqual([
      { type: 'text', text: 'Summarize this.\n\n[Attached image: photo.png (image/png)]' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,abc123' } },
    ])
  })

  it('sends Ollama image attachments through the images field', async () => {
    const fetch = mockFetchWithJson({
      message: { content: 'done' },
      prompt_eval_count: 12,
      eval_count: 2,
      load_duration: 2_000_000_000,
      prompt_eval_duration: 300_000_000,
      eval_duration: 1_200_000_000,
    })

    const result = await runModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434' }, [{
      ...baseMessage,
      attachments: [{
        sourceId: 'attachment_diagram', fileName: 'diagram.png',
        name: 'diagram.png',
        type: 'image',
        contentType: 'image/png',
        image: 'data:image/png;base64,abc123',
      }],
    }])

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.messages[0]).toEqual({
      role: 'user',
      content: 'Summarize this.\n\n[Attached image: diagram.png (image/png)]',
      images: ['abc123'],
    })
    expect(request.keep_alive).toBe('5m')
    expect(request.options).toMatchObject(ollamaOptionPresets.chat)
    expect(result.cachedTokens).toBeUndefined()
    expect(result.loadDurationMs).toBe(2000)
    expect(result.promptEvalDurationMs).toBe(300)
    expect(result.evalDurationMs).toBe(1200)
    expect(result.contextWindow).toMatchObject({
      modelName: 'qwen2.5:32b',
      numCtx: ollamaOptionPresets.chat.num_ctx,
      inputTokens: 12,
      outputTokens: 2,
      contextExhausted: false,
      contextTooLarge: false,
    })
  })

  it('marks an Ollama response as context exhausted when prompt eval reaches num_ctx', async () => {
    mockFetchWithJson({
      message: { content: 'done' },
      prompt_eval_count: 32,
      eval_count: 1,
    })

    const result = await runModel({ provider: 'ollama', model: 'tiny' }, [baseMessage], undefined, undefined, {
      ollamaOptions: { num_ctx: 32 },
    })

    expect(result.contextWindow).toMatchObject({
      modelName: 'tiny',
      numCtx: 32,
      inputTokens: 32,
      contextExhausted: true,
    })
  })

  it('passes abort signals to non-streaming model requests', async () => {
    const fetch = mockFetchWithJson({ message: { content: 'done' } })
    const controller = new AbortController()

    await runModel({ provider: 'ollama', model: 'qwen2.5:32b' }, [baseMessage], undefined, controller.signal)

    // The timeout owner links the caller's signal to its limit, so the request aborts with the caller.
    const signal = (fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal
    expect(signal?.aborted).toBe(false)
    controller.abort()
    expect(signal?.aborted).toBe(true)
  })

  it('derives effective Ollama base URLs from local app settings unless a model overrides them', () => {
    expect(defaultOllamaBaseUrl).toBe('http://localhost:11434')
    expect(normalizedOllamaBaseUrl(' http://ollama.test:11434/ ')).toBe('http://ollama.test:11434')
    expect(modelWithEffectiveOllamaBaseUrl({ provider: 'ollama', model: 'qwen3.6:27b' }, 'http://ollama.test:11434')).toEqual({
      provider: 'ollama',
      model: 'qwen3.6:27b',
      baseUrl: 'http://ollama.test:11434',
    })
    expect(modelWithEffectiveOllamaBaseUrl({ provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://override.test:11434' }, 'http://ollama.test:11434')).toEqual({
      provider: 'ollama',
      model: 'qwen3.6:27b',
      baseUrl: 'http://override.test:11434',
    })
    expect(modelForLocalSettings({ provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://ollama.test:11434' }, 'http://ollama.test:11434')).toEqual({
      provider: 'ollama',
      model: 'qwen3.6:27b',
    })
  })

  it('lists as embedding models only those whose /api/show capabilities say embedding (J6-3)', async () => {
    const shows: Record<string, unknown> = {
      'nomic-embed-text': { capabilities: ['embedding'] },
      'qwen3:8b': { capabilities: ['completion', 'tools'] },
      'old-server-model': {},
    }
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { model } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { model: string }
      if (model === 'broken') return new Response('nope', { status: 500 })
      return new Response(JSON.stringify(shows[model]), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetch)
    await expect(ollamaEmbeddingModelNames(['nomic-embed-text', 'qwen3:8b', 'old-server-model', 'broken'], 'http://localhost:11434'))
      .resolves.toEqual(['nomic-embed-text', 'old-server-model', 'broken'])
    expect(at(fetch.mock.calls, 0)[0]).toBe('http://localhost:11434/api/show')
  })

  it('reports Ollama connection failures with the server URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    await expect(runModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434/' }, [baseMessage]))
      .rejects.toThrow('Unable to connect to Ollama at http://localhost:11434: fetch failed')
  })

  it('does not call Ollama from the mobile build', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(runModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434/' }, [baseMessage]))
      .rejects.toThrow('Ollama is not available on iPhone or iPad')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('passes bounded generation options to mobile MLX', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    capacitorMocks.runPrompt.mockResolvedValue({ text: 'done', modelId: 'mlx-test', durationSeconds: 1.25 })
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })

    const result = await runModel({ provider: 'mlx', model: 'mlx-test' }, [baseMessage], undefined, undefined, {
      ollamaOptions: ollamaOptionPresets.deterministic,
    })

    expect(capacitorMocks.runPrompt).toHaveBeenCalledWith({
      modelId: 'mlx-test',
      prompt: 'Summarize this.',
      instructions: '',
      history: [],
      maxNewTokens: mobileMlxGenerationDefaults.maxNewTokens,
      contextTokenLimit: mobileMlxGenerationDefaults.contextTokenLimit,
    })
    expect(result.content).toBe('done')
  })

  it('sends mobile MLX structured turns and reports a newest message cut to the budget (AI1)', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    capacitorMocks.runPrompt.mockResolvedValue({ text: 'ok', modelId: 'mlx-test', durationSeconds: 1 })
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })
    const at = new Date(0).toISOString()
    const result = await runModel({ provider: 'mlx', model: 'mlx-test' }, [
      { id: 's', role: 'system', content: 'Be brief.', createdAt: at },
      { id: 'u1', role: 'user', content: 'earlier', createdAt: at },
      { id: 'a1', role: 'assistant', content: 'answer', createdAt: at },
      { id: 'u2', role: 'user', content: 'x'.repeat(9000), createdAt: at },
    ], undefined, undefined, { ollamaOptions: ollamaOptionPresets.chat })
    const request = capacitorMocks.runPrompt.mock.calls.at(-1)?.[0]
    expect(request).toMatchObject({ instructions: 'Be brief.', maxNewTokens: mobileMlxGenerationDefaults.chatMaxNewTokens })
    expect(request.prompt).toMatch(/^x{1000}.*\[Message shortened: /su)
    expect(result.contextWindow?.promptTruncated).toBe(true)
  })

  it('strips Qwen thinking from mobile MLX output before chat or task extraction sees it', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    capacitorMocks.runPrompt.mockResolvedValue({ text: '<think>\nplan the YAML\n</think>\n\n- title: Send budget\n', modelId: 'mlx-test', durationSeconds: 1 })
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })

    const result = await runModel({ provider: 'mlx', model: 'mlx-test' }, [baseMessage])

    expect(result.content).toBe('- title: Send budget\n')
  })

  it('does not start mobile MLX generation below the memory floor', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    capacitorMocks.snapshotMemory.mockResolvedValue({
      availableMemoryBytes: mobileMlxMinimumAvailableMemoryBytes - 1,
    })

    await expect(runModel({ provider: 'mlx', model: 'mlx-test' }, [baseMessage]))
      .rejects.toThrow('Out of memory.')
    expect(capacitorMocks.runPrompt).not.toHaveBeenCalled()
  })

  it('blocks a larger MLX model below its own memory requirement even above the generic floor', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const bigModel = 'mlx-community/Qwen3-4B-4bit'
    const bigModelFloor = mobileMlxMinimumAvailableMemoryBytesFor(bigModel)
    expect(bigModelFloor).toBeGreaterThan(mobileMlxMinimumAvailableMemoryBytes)
    capacitorMocks.snapshotMemory.mockResolvedValue({
      // Above the generic 800 MB floor, but below this model's own requirement.
      availableMemoryBytes: mobileMlxMinimumAvailableMemoryBytes + 1,
    })

    await expect(runModel({ provider: 'mlx', model: bigModel }, [baseMessage]))
      .rejects.toThrow('Out of memory.')
    expect(capacitorMocks.runPrompt).not.toHaveBeenCalled()
  })

  it('allows a larger MLX model once available memory meets its own requirement', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const bigModel = 'mlx-community/Qwen3-4B-4bit'
    capacitorMocks.runPrompt.mockResolvedValue({ text: 'done', modelId: bigModel, durationSeconds: 1 })
    capacitorMocks.snapshotMemory.mockResolvedValue({
      availableMemoryBytes: mobileMlxMinimumAvailableMemoryBytesFor(bigModel),
    })

    await expect(runModel({ provider: 'mlx', model: bigModel }, [baseMessage])).resolves.toBeTruthy()
    expect(capacitorMocks.runPrompt).toHaveBeenCalled()
  })

  it('uses the larger mobile MLX cap for chat-like requests and trims old context', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    capacitorMocks.runPrompt.mockResolvedValue({ text: 'done', modelId: 'mlx-test', durationSeconds: 1 })
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })

    const longSystem = 'rules '.repeat(2000)
    await runModel({ provider: 'mlx', model: 'mlx-test' }, [
      { ...baseMessage, role: 'system', content: longSystem },
      { ...baseMessage, id: 'msg_old', content: 'old context' },
      { ...baseMessage, id: 'msg_new', content: 'latest question' },
    ], undefined, undefined, {
      ollamaOptions: ollamaOptionPresets.chat,
    })

    const call = capacitorMocks.runPrompt.mock.calls[0]?.[0]
    expect(call.maxNewTokens).toBe(mobileMlxGenerationDefaults.chatMaxNewTokens)
    expect(call.contextTokenLimit).toBe(mobileMlxGenerationDefaults.contextTokenLimit)
    expect(call.prompt.length).toBeLessThanOrEqual(mobileMlxGenerationDefaults.contextTokenLimit * 4)
    expect(call.prompt).toContain('latest question')
  })

  it.each([
    ['answers', 200],
    ['fails', 500],
  ])('holds the desktop MLX server for the request and releases it once the request %s', async (_label, status) => {
    const releaseServer = vi.fn(() => Promise.resolve())
    const ensureServer = vi.fn(() => Promise.resolve({ baseUrl: 'http://127.0.0.1:40123/', leaseId: 'lease-1' }))
    vi.stubGlobal('window', { poutine: { mlx: { ensureServer, releaseServer } } })
    vi.stubGlobal('fetch', vi.fn(async () => {
      expect(releaseServer).not.toHaveBeenCalled()
      return new Response(JSON.stringify(status === 200 ? { choices: [{ message: { content: 'done' } }] } : { error: 'boom' }), { status })
    }))
    const run = runModel({ provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' }, [baseMessage])
    if (status === 200) await expect(run).resolves.toMatchObject({ content: 'done' })
    else await expect(run).rejects.toThrow()
    expect(ensureServer).toHaveBeenCalledWith('mlx-community/Qwen3-4B-4bit')
    expect(releaseServer).toHaveBeenCalledExactlyOnceWith('lease-1')
  })

  it('reports OpenAI-compatible endpoint connection failures with the server URL', async () => {
    setProviderRetryPolicy({ ...defaultProviderRetryPolicy, retries: 0, baseMs: 1, maxMs: 1 })
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    await expect(runModel({ provider: 'openaiCompatible', model: 'claude-sonnet-4', baseUrl: 'http://localhost:4000/v1/' }, [baseMessage]))
      .rejects.toThrow('Unable to connect to OpenAI-compatible endpoint at http://localhost:4000/v1: fetch failed')
    setProviderRetryPolicy(defaultProviderRetryPolicy)
  })

  it('warms Ollama models with keep alive', async () => {
    const fetch = mockFetchWithJson({ message: { content: '' } })

    await warmOllamaModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434' })

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request).toMatchObject({
      model: 'qwen2.5:32b',
      keep_alive: '5m',
      options: { num_predict: 1 },
    })
    expect((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal).toBeInstanceOf(AbortSignal)
  })

  it('unloads Ollama models with keep alive zero', async () => {
    const fetch = mockFetchWithJson({ done: true })

    await unloadOllamaModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434' })

    expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/generate', expect.any(Object))
    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request).toMatchObject({
      model: 'qwen2.5:32b',
      stream: false,
      keep_alive: 0,
    })
    expect((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal).toBeInstanceOf(AbortSignal)
  })

  it('aborts warmup requests that do not return', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetch)

    await expect(warmOllamaModel({ provider: 'ollama', model: 'qwen2.5:32b' }, { timeoutMs: 20 })).rejects.toThrow(/aborted/i)
  })

  it('streams Ollama responses and returns final token timing details', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input
      void init
      return new Response([
        JSON.stringify({ message: { content: 'hel' }, done: false }),
        JSON.stringify({
          message: { content: 'lo' },
          done: true,
          prompt_eval_count: 9,
          eval_count: 2,
          total_duration: 4_000_000_000,
          load_duration: 1_000_000_000,
          prompt_eval_duration: 500_000_000,
          eval_duration: 2_500_000_000,
        }),
        '',
      ].join('\n'), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)

    const updates: string[] = []
    let final
    const controller = new AbortController()
    for await (const update of streamModel({ provider: 'ollama', model: 'qwen2.5:32b' }, [baseMessage], undefined, controller.signal)) {
      updates.push(update.content)
      final = update
    }

    // The timeout owner links the caller's signal to its limit, so the request aborts with the caller.
    const signal = (fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal
    expect(signal?.aborted).toBe(false)
    controller.abort()
    expect(signal?.aborted).toBe(true)
    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.stream).toBe(true)
    expect(request.keep_alive).toBe('5m')
    expect(request.options).toMatchObject(ollamaOptionPresets.chat)
    expect(updates).toEqual(['hel', 'hello'])
    expect(final).toMatchObject({
      inputTokens: 9,
      outputTokens: 2,
      latencyMs: 4000,
      loadDurationMs: 1000,
      promptEvalDurationMs: 500,
      evalDurationMs: 2500,
    })
  })

  it('streams partial NDJSON lines without yielding duplicated content', async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(controller) {
        const first = JSON.stringify({ message: { content: 'part' }, done: false })
        const second = JSON.stringify({ message: { content: 'ial' }, done: true, done_reason: 'stop', prompt_eval_count: 4, eval_count: 2 })
        controller.enqueue(encoder.encode(`${first.slice(0, 12)}`))
        controller.enqueue(encoder.encode(`${first.slice(12)}\n${second}\n`))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })))

    const updates = []
    for await (const update of streamModel({ provider: 'ollama', model: 'qwen3:30b' }, [baseMessage])) {
      updates.push(update)
    }

    expect(updates.map((update) => update.content)).toEqual(['part', 'partial'])
    expect(updates.at(-1)?.contextWindow).toMatchObject({
      modelName: 'qwen3:30b',
      finishReason: 'stop',
      inputTokens: 4,
      outputTokens: 2,
    })
  })

  it('falls back to non-streaming Ollama when the streaming response has no body', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input
      const body = JSON.parse(scalarText(init?.body))
      if (body.stream) return new Response(null, { status: 200 })
      return new Response(JSON.stringify({ message: { content: 'fallback' }, prompt_eval_count: 5, eval_count: 1 }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)

    const updates = []
    for await (const update of streamModel({ provider: 'ollama', model: 'qwen2.5:32b' }, [baseMessage])) {
      updates.push(update)
    }

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(updates).toEqual([expect.objectContaining({ content: 'fallback', inputTokens: 5, outputTokens: 1 })])
  })

  it('saves a reasoning summary for streamed Ollama thinking without exposing raw thinking', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      JSON.stringify({ message: { thinking: 'raw private step one' }, done: false }),
      JSON.stringify({ message: { content: 'answer', thinking: ' raw private step two' }, done: true }),
      '',
    ].join('\n'), { status: 200 })))

    let final
    for await (const update of streamModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [baseMessage])) {
      final = update
    }

    expect(final?.reasoningSummary).toContain('private reasoning stream')
    expect(final?.reasoningSummary).toContain('characters')
    expect(final?.reasoningSummary).not.toContain('raw private step')
  })

  it('reports streaming Ollama connection failures with the server URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    await expect(async () => {
      for await (const update of streamModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434/' }, [baseMessage])) {
        void update
        // Consume the stream.
      }
    }).rejects.toThrow('Unable to connect to Ollama at http://localhost:11434: fetch failed')
  })

  it('does not stream Ollama from the mobile build', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(async () => {
      for await (const update of streamModel({ provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434/' }, [baseMessage])) {
        void update
      }
    }).rejects.toThrow('Ollama is not available on iPhone or iPad')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('maps non-streaming context window errors to structured metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: 'prompt length exceeds maximum context length', code: 'context_length_exceeded' },
    }), { status: 400 })))

    await expect(runModel({ provider: 'openai', model: 'gpt-4.1' }, [baseMessage], 'test-key'))
      .rejects.toMatchObject({
        name: 'AiContextWindowError',
        contextWindow: expect.objectContaining({ contextTooLarge: true, contextExhausted: true }),
      })
  })

  it('maps streaming Ollama context window errors to structured metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('context window overflow', { status: 400 })))

    await expect(async () => {
      for await (const update of streamModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [baseMessage], undefined, undefined, {
        ollamaOptions: { num_ctx: 2048 },
      })) {
        void update
      }
    }).rejects.toMatchObject({
      name: 'AiContextWindowError',
      contextWindow: expect.objectContaining({ modelName: 'qwen3.6:27b', numCtx: 2048 }),
    } satisfies Partial<AiContextWindowError>)
  })

  it('allows call sites to choose explicit Ollama generation options', async () => {
    const fetch = mockFetchWithJson({ message: { content: 'done' } })

    await runModel({ provider: 'ollama', model: 'qwen2.5:32b' }, [baseMessage], undefined, undefined, {
      ollamaOptions: ollamaOptionPresets.deterministic,
    })

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.options).toEqual(ollamaOptionPresets.deterministic)
  })

  it('allows structured call sites to disable Ollama thinking output', async () => {
    const fetch = mockFetchWithJson({ message: { content: 'done' } })

    await runModel({ provider: 'ollama', model: 'gemma4:12b' }, [baseMessage], undefined, undefined, {
      ollamaOptions: ollamaOptionPresets.deterministic,
      ollamaThink: false,
    })

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.think).toBe(false)
    expect(request.options).toEqual(ollamaOptionPresets.deterministic)
  })

  it('keeps hybrid-thinking Qwen3 models on low thinking when a call site disables thinking', async () => {
    // Ollama 0.34 + qwen3.6/3.8 answer "[]" in two tokens to the real extraction prompt when
    // think is false; think "low" answers correctly but needs ~2.7k tokens, past the 1024 cap.
    const fetch = mockFetchWithJson({ message: { content: 'done' } })

    await runModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [baseMessage], undefined, undefined, {
      ollamaOptions: ollamaOptionPresets.deterministic,
      ollamaThink: false,
    })

    const request = JSON.parse(scalarText((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(request.think).toBe('low')
    expect(request.options).toEqual({ ...ollamaOptionPresets.deterministic, num_predict: 4096 })
  })

  it('saves a reasoning summary for non-streaming Ollama thinking without exposing raw thinking', async () => {
    const fetch = mockFetchWithJson({ message: { content: 'done', thinking: 'raw private nonstream' } })

    const response = await runModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [baseMessage])

    expect(fetch).toHaveBeenCalled()
    expect(response.reasoningSummary).toContain('private reasoning stream')
    expect(response.reasoningSummary).not.toContain('raw private nonstream')
  })

  it('lists installed and loaded Ollama models', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = scalarText(input)
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({
          models: [{
            name: 'qwen2.5:32b',
            digest: 'abc',
            size: 123,
            modified_at: '2026-05-16T10:00:00Z',
          }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        models: [{
          name: 'qwen2.5:32b',
          digest: 'abc',
          size: 123,
          size_vram: 120,
          expires_at: '2026-05-16T10:30:00Z',
        }],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)

    const inventory = await listOllamaModels('http://localhost:11434/')

    expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/tags', expect.any(Object))
    expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/ps', expect.any(Object))
    expect(inventory.installed).toEqual([expect.objectContaining({ name: 'qwen2.5:32b', digest: 'abc' })])
    expect(inventory.loaded).toEqual([expect.objectContaining({ name: 'qwen2.5:32b', sizeVram: 120 })])
  })

  it('keeps installed Ollama inventory when loaded model lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = scalarText(input)
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ model: 'granite4:small' }, { name: 'qwen3:30b' }, { name: '' }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: 'ps unavailable' }), { status: 503 })
    }))

    const inventory = await listOllamaModels('http://localhost:11434')

    expect(inventory.installed.map((model) => model.name)).toEqual(['granite4:small', 'qwen3:30b'])
    expect(inventory.loaded).toEqual([])
    expect(inventory.loadError).toBe('ps unavailable.')
  })

  it('reports Ollama inventory connection failures with the server URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    await expect(listOllamaModels('http://localhost:11434/'))
      .rejects.toThrow('Unable to list Ollama models at http://localhost:11434: Unable to connect to Ollama at http://localhost:11434: fetch failed')
  })

  it('keeps OpenAI cached token counts only when the provider reports them', async () => {
    mockFetchWithJson({
      choices: [{ message: { content: 'done' } }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    })

    const result = await runModel({ provider: 'openai', model: 'gpt-4.1' }, [baseMessage], 'test-key')

    expect(result.cachedTokens).toBe(0)
  })
})

describe('embedOllamaTexts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('posts texts to /api/embed and returns one vector per input', async () => {
    const fetch = mockFetchWithJson({ embeddings: [[0.1, 0.2], [0.3, 0.4]] })

    const vectors = await embedOllamaTexts('nomic-embed-text', ['alpha', 'beta'], 'http://localhost:11434/')

    expect(vectors).toEqual([[0.1, 0.2], [0.3, 0.4]])
    const [url, init] = itemAt(fetch.mock.calls, 0)
    expect(scalarText(url)).toBe('http://localhost:11434/api/embed')
    const body = JSON.parse(scalarText(init?.body))
    expect(body.model).toBe('nomic-embed-text')
    expect(body.input).toEqual(['alpha', 'beta'])
  })

  it('returns [] without fetching for empty input and rejects on count mismatch', async () => {
    const fetch = mockFetchWithJson({ embeddings: [[0.1]] })

    expect(await embedOllamaTexts('nomic-embed-text', [])).toEqual([])
    expect(fetch).not.toHaveBeenCalled()

    await expect(embedOllamaTexts('nomic-embed-text', ['alpha', 'beta'])).rejects.toThrow(/2 inputs/)
  })

  // iPhone semantic search follows the iPhone direct path (decision 8): a configured
  // plain-HTTP Ollama address is refused before any request; only a paired Mac's relay embeds.
  it.each([
    ['a LAN address', 'http://192.168.1.20:11434'],
    ['loopback', 'http://127.0.0.1:11434'],
    ['the default', undefined],
  ])('refuses a plain-HTTP Ollama on the mobile build (%s)', async (_label, baseUrl) => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const fetch = mockFetchWithJson({ embeddings: [[0.1]] })

    await expect(embedOllamaTexts('nomic-embed-text', ['alpha'], baseUrl)).rejects.toThrow(/paired Mac's shared Ollama/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('embeds through a paired Mac\'s relay on the mobile build', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const fetch = mockFetchWithJson({ embeddings: [[9]] })
    const pairedOllamaRequest = wholeReplyRelay(() => ({ status: 200, body: '{"embeddings":[[0.5,0.25]]}' }))
    initPlatformApi(testPlatformApi({ pairedOllamaRequest }))
    try {
      expect(await embedOllamaTexts('nomic-embed-text', ['alpha'], pairedOllamaBaseUrl('mac_a'))).toEqual([[0.5, 0.25]])
    } finally {
      initPlatformApi(null as never)
    }
    expect(pairedOllamaRequest).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'mac_a', method: 'POST', path: '/api/embed' }), expect.any(Function))
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('OpenAI-compatible endpoints', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setProviderRetryPolicy(defaultProviderRetryPolicy)
  })

  function sseResponse(events: unknown[]) {
    return new Response(events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }

  it('streams chat completions token by token with usage', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => sseResponse([
      { choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
      '[DONE]',
    ]))
    vi.stubGlobal('fetch', fetch)
    const updates: string[] = []
    let final
    const stream = streamModel({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://localhost:4000/v1' }, [baseMessage], 'sk-test')
    for (;;) {
      const next = await stream.next()
      if (next.done) { final = next.value; break }
      updates.push(next.value.content)
    }
    expect(updates).toEqual(['Hel', 'Hello'])
    expect(final).toMatchObject({ content: 'Hello', inputTokens: 7, outputTokens: 2 })
    expect(fetch).toHaveBeenCalledWith('http://localhost:4000/v1/chat/completions', expect.any(Object))
    const init = fetch.mock.calls[0]?.[1] as RequestInit | undefined
    expect(JSON.parse(scalarText(init?.body))).toMatchObject({ model: 'qwen', stream: true, stream_options: { include_usage: true } })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test')
  })

  it('streams OpenAI and Azure OpenAI too', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => sseResponse([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]']))
    vi.stubGlobal('fetch', fetch)
    for await (const update of streamModel({ provider: 'azure', model: 'gpt', baseUrl: 'https://x.openai.azure.com/openai/deployments/gpt' }, [baseMessage], 'az-key')) {
      expect(update.content).toBe('ok')
    }
    const init = fetch.mock.calls[0]?.[1] as RequestInit | undefined
    expect(scalarText(fetch.mock.calls[0]?.[0])).toMatch(/\/openai\/deployments\/gpt\/chat\/completions\?api-version=/)
    expect(new Headers(init?.headers).get('api-key')).toBe('az-key')
    expect(JSON.parse(scalarText(init?.body)).stream).toBe(true)
  })

  it('retries a 503 / 429 with backoff before giving up', async () => {
    setProviderRetryPolicy({ ...defaultProviderRetryPolicy, retries: 2, baseMs: 1, maxMs: 2 })
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'third time' } }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const response = await runModel({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://localhost:4000/v1' }, [baseMessage])
    expect(response.content).toBe('third time')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('names the provider "OpenAI-compatible endpoint" in errors', async () => {
    setProviderRetryPolicy({ ...defaultProviderRetryPolicy, retries: 0, baseMs: 1, maxMs: 1 })
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))
    await expect(runModel({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://localhost:4000/v1/' }, [baseMessage]))
      .rejects.toThrow('Unable to connect to OpenAI-compatible endpoint at http://localhost:4000/v1: fetch failed')
    await expect(runModel({ provider: 'openaiCompatible', model: 'qwen' }, [baseMessage]))
      .rejects.toThrow('OpenAI-compatible endpoint base URL is required')
  })
})

describe('Ollama memory guardrails', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    enableOllamaResidencyGuard(false)
    resetPowerSourceForTests()
  })

  it('unloads another resident chat model before switching (one model loaded) and keeps embeddings', async () => {
    enableOllamaResidencyGuard(true)
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = scalarText(url)
      if (href.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [] }), { status: 200 })
      if (href.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [{ name: 'qwen3.6:27b' }, { name: 'nomic-embed-text:latest' }] }), { status: 200 })
      if (href.endsWith('/api/generate')) return new Response(JSON.stringify({ done: true }), { status: 200 })
      expect(JSON.parse(scalarText(init?.body)).model).toBe('gemma4:26b')
      return new Response(JSON.stringify({ message: { content: 'ok' }, done: true }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)
    await runModel({ provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://localhost:11434' }, [baseMessage])
    const unloads = fetch.mock.calls.filter(([url]) => scalarText(url).endsWith('/api/generate')).map(([, init]) => JSON.parse(scalarText(init?.body)))
    expect(unloads).toEqual([expect.objectContaining({ model: 'qwen3.6:27b', keep_alive: 0 })])
  })

  it('uses a short keep-alive on battery', async () => {
    noteHostPower('battery')
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ message: { content: 'ok' }, done: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await runModel({ provider: 'ollama', model: 'gemma4:26b' }, [baseMessage])
    await new Promise((resolve) => setTimeout(resolve, 0))
    await runModel({ provider: 'ollama', model: 'gemma4:26b' }, [baseMessage])
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(scalarText(init?.body)))
    expect(bodies.at(-1)?.keep_alive).toBe('5m')
  })
})

describe('model stream failures (M1, M2, AI2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setProviderRetryPolicy(defaultProviderRetryPolicy)
  })

  async function drain(stream: AsyncGenerator<{ content: string }, { content: string }, void>) {
    const seen: string[] = []
    try {
      for (;;) {
        const next = await stream.next()
        if (next.done) return { seen, final: next.value, error: undefined }
        seen.push(next.value.content)
      }
    } catch (error) {
      return { seen, final: undefined, error }
    }
  }

  function sse(events: unknown[], options: { done?: boolean } = {}) {
    const lines = events.map((event) => `data: ${JSON.stringify(event)}\n\n`)
    if (options.done !== false) lines.push('data: [DONE]\n\n')
    return new Response(lines.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }

  const openaiCompatible = { provider: 'openaiCompatible' as const, model: 'qwen', baseUrl: 'http://localhost:4000/v1' }

  it('OpenAI SSE: a mid-stream error event throws with the partial text, not a finished reply (M1)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { content: 'Par' } }] },
      { error: { message: 'upstream overloaded', type: 'server_error' } },
    ])))
    const { seen, final, error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(seen).toEqual(['Par'])
    expect(final).toBeUndefined()
    expect(error).toBeInstanceOf(AiProviderError)
    expect(error).toMatchObject({ code: 'stream-error', message: 'OpenAI-compatible stopped with an error: upstream overloaded.' })
  })

  it('OpenAI SSE: finish_reason length reports the reply as truncated (M2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { content: 'Long' } }] },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ])))
    const { final, error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(error).toBeUndefined()
    expect((final as { contextWindow?: unknown }).contextWindow).toMatchObject({ finishReason: 'length', reportedTruncation: true })
  })

  it('OpenAI SSE: a stream cut off before [DONE] or a finish_reason is incomplete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([{ choices: [{ delta: { content: 'Cut' } }] }], { done: false })))
    const { seen, error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'incomplete' })
    expect(seen).toEqual(['Cut'])
  })

  it('OpenAI SSE: a chunk that is not JSON fails the stream and keeps the partial text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      'data: {"choices":[{"delta":{"content":"Par"}}]}\n\n',
      'data: {not json}\n\n',
      'data: [DONE]\n\n',
    ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })))
    const { seen, final, error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(seen).toEqual(['Par'])
    expect(final).toBeUndefined()
    expect(error).toMatchObject({
      code: 'stream-error',
      message: 'OpenAI-compatible stopped with an error: The stream sent a chunk that is not JSON.',
    })
  })

  it('OpenAI SSE: a non-OK JSON body shows its message, not the raw JSON (J2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Invalid model name', type: 'invalid_request_error' } }), { status: 400 })))
    const { error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(error).toMatchObject({ code: 'request-failed', status: 400, message: 'Invalid model name.' })
  })

  it.each([
    ['OpenAI-compatible', openaiCompatible, { error: { message: 'The model `qwen` does not exist', type: 'invalid_request_error', code: 'model_not_found' } }],
    ['Anthropic', { provider: 'anthropic' as const, model: 'claude-gone-1' }, { type: 'error', error: { type: 'not_found_error', message: 'model: claude-gone-1' } }],
  ])('%s: model_not_found is a typed ModelNotFoundError that offers Choose Model (R14)', async (provider, model, body) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 404 })))
    setProviderRetryPolicy({ ...defaultProviderRetryPolicy, retries: 0, baseMs: 1, maxMs: 1 })
    const { error } = await drain(streamModel(model, [baseMessage], 'sk-test'))
    expect(error).toBeInstanceOf(ModelNotFoundError)
    expect(error).toMatchObject({ code: 'model-not-found', model: model.model, action: 'chat.chooseModel', message: `${provider} has no model "${model.model}". Choose another model.` })
  })

  it('OpenAI SSE: a 404 without model_not_found stays a plain request failure (R14)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'No such route', type: 'invalid_request_error' } }), { status: 404 })))
    const { error } = await drain(streamModel(openaiCompatible, [baseMessage], 'sk-test'))
    expect(error).not.toBeInstanceOf(ModelNotFoundError)
    expect(error).toMatchObject({ code: 'request-failed', status: 404 })
  })

  it('Ollama: an error line after the stream started throws with the partial text (AI2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      JSON.stringify({ message: { content: 'Partial' }, done: false }),
      JSON.stringify({ error: 'an error was encountered while running the model' }),
      '',
    ].join('\n'), { status: 200 })))
    const { seen, error } = await drain(streamModel({ provider: 'ollama', model: 'qwen3:30b' }, [baseMessage]))
    expect(seen).toEqual(['Partial'])
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'stream-error', message: 'Ollama stopped with an error: an error was encountered while running the model.' })
  })

  it('Ollama: a line that is not JSON fails the stream and keeps the partial text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      JSON.stringify({ message: { content: 'Partial' }, done: false }),
      '{not json}',
      '',
    ].join('\n'), { status: 200 })))
    const { seen, final, error } = await drain(streamModel({ provider: 'ollama', model: 'qwen3:30b' }, [baseMessage]))
    expect(seen).toEqual(['Partial'])
    expect(final).toBeUndefined()
    expect(error).toMatchObject({
      code: 'stream-error',
      message: 'Ollama stopped with an error: The stream sent a chunk that is not JSON.',
    })
  })

  it('Ollama: a stream that ends without done is a typed incomplete error, not a complete reply (AI2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`${JSON.stringify({ message: { content: 'Half' }, done: false })}\n`, { status: 200 })))
    const { seen, error } = await drain(streamModel({ provider: 'ollama', model: 'qwen3:30b' }, [baseMessage]))
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'incomplete', message: 'Ollama stopped before the reply finished.' })
    expect(seen).toEqual(['Half'])
  })

  it('Ollama: a 404 "model not found" is a typed ModelNotInstalledError with no raw JSON (AI2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'model "qwen9:1b" not found, try pulling it first' }), { status: 404 })))
    const { error } = await drain(streamModel({ provider: 'ollama', model: 'qwen9:1b' }, [baseMessage]))
    expect(error).toBeInstanceOf(ModelNotInstalledError)
    expect(error).toMatchObject({ code: 'model-not-installed', model: 'qwen9:1b', message: 'The model "qwen9:1b" isn\'t installed in Ollama.' })
    expect((error as Error).message.startsWith('{')).toBe(false)
  })

  it('Ollama: another non-OK body goes through the one mapper (AI2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'server busy' }), { status: 503 })))
    setProviderRetryPolicy({ ...defaultProviderRetryPolicy, retries: 0, baseMs: 1, maxMs: 1 })
    const { error } = await drain(streamModel({ provider: 'ollama', model: 'qwen3:30b' }, [baseMessage]))
    expect(error).toMatchObject({ code: 'request-failed', message: 'server busy.' })
  })
})
