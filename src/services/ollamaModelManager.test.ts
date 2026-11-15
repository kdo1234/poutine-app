import { afterEach, describe, expect, it, vi } from 'vitest'
import { ollamaPullFailure, ollamaPullMessage, type OllamaModelPullProgressEvent, type OllamaModelPullRequest, type OllamaModelPullResult } from '../platform/componentPlatformTypes'
import { initPlatformApi } from '../platform/platformApi'
import { reportOsReachability, resetReachabilityForTests } from '../domain/networkReachability'
import type { PlatformApi } from '../platform/platformApiTypes'
import { deleteOllamaModel, ollamaDeleteErrorText, pullOllamaModel, readOllamaHuggingFaceSource, readOllamaModelSourceChoice, saveOllamaModelSourceChoice } from './ollamaModelManager'
import { scalarText } from '../domain/scalarText'

/** The main-process component owner as the preload exposes it: one pull, progress events, cancel. */
function fakeOwner(answer: (request: OllamaModelPullRequest, emit: (event: OllamaModelPullProgressEvent) => void) => Promise<OllamaModelPullResult>) {
  const listeners = new Set<(event: OllamaModelPullProgressEvent) => void>()
  const emit = (event: OllamaModelPullProgressEvent) => listeners.forEach((listener) => listener(event))
  const api = {
    ollamaModelPull: vi.fn((request: OllamaModelPullRequest) => answer(request, emit)),
    ollamaModelPullCancel: vi.fn(async (_requestId: string) => undefined),
    onOllamaModelPullProgress: (listener: (event: OllamaModelPullProgressEvent) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  initPlatformApi(api as unknown as PlatformApi)
  return { api, listeners }
}

describe('ollamaModelManager (renderer side of the component owner)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    initPlatformApi(null as never)
  })

  it('asks main to pull and relays only its own progress', async () => {
    const { api, listeners } = fakeOwner(async (request, emit) => {
      emit({ requestId: 'someone-else', progress: { phase: 'download', fraction: 0.9 } })
      emit({ requestId: request.requestId, progress: { phase: 'download', fraction: 0.5 } })
      emit({ requestId: request.requestId, progress: { phase: 'verify', fraction: 1 } })
      return { ok: true }
    })
    const progress: Array<number | null> = []
    await pullOllamaModel('granite4.1:3b', 'http://localhost:11434/', { onProgress: (p) => progress.push(p.fraction) })
    expect(api.ollamaModelPull).toHaveBeenCalledWith(expect.objectContaining({ model: 'granite4.1:3b', baseUrl: 'http://localhost:11434' }))
    expect(progress).toEqual([0.5, 1])
    expect(listeners.size).toBe(0)
  })

  it('surfaces the owner\'s error, and a cancel as an AbortError', async () => {
    fakeOwner(async () => ollamaPullFailure('failed'))
    await expect(pullOllamaModel('x', 'http://localhost:11434')).rejects.toThrow(ollamaPullMessage('failed'))

    let finish: (result: OllamaModelPullResult) => void = () => undefined
    const { api } = fakeOwner(() => new Promise((resolve) => { finish = resolve }))
    const controller = new AbortController()
    const pull = pullOllamaModel('x', 'http://localhost:11434', { signal: controller.signal })
    await Promise.resolve()
    controller.abort()
    expect(api.ollamaModelPullCancel).toHaveBeenCalledWith(api.ollamaModelPull.mock.calls[0]?.[0].requestId)
    finish(ollamaPullFailure('cancelled'))
    await expect(pull).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('refuses to pull to or delete from another machine', async () => {
    const { api } = fakeOwner(async () => ({ ok: true }))
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(pullOllamaModel('x', 'http://192.168.1.20:11434')).rejects.toThrow(/this device/)
    await expect(deleteOllamaModel('x', 'http://192.168.1.20:11434')).rejects.toThrow(/this device/)
    expect(api.ollamaModelPull).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('says downloads need the desktop app when there is no owner', async () => {
    initPlatformApi({} as PlatformApi)
    await expect(pullOllamaModel('x', 'http://localhost:11434')).rejects.toThrow(/desktop app/)
  })

  it('shows the sentence in Ollama\'s JSON delete error, or a plain fallback', async () => {
    expect(ollamaDeleteErrorText('{"error":"model is in use"}', 500)).toBe('model is in use')
    expect(ollamaDeleteErrorText('boom', 500)).toBe('boom')
    expect(ollamaDeleteErrorText('', 502)).toMatch(/HTTP 502/)
    const fetch = vi.fn(async () => new Response('{"error":"model is in use"}', { status: 500 }))
    vi.stubGlobal('fetch', fetch)
    await expect(deleteOllamaModel('x', 'http://localhost:11434')).rejects.toThrow('model is in use')
  })

  it('deletes a model', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await deleteOllamaModel('granite4.1:3b', 'http://localhost:11434/')
    expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/delete', expect.objectContaining({ method: 'DELETE' }))
    expect(JSON.parse(scalarText(fetch.mock.calls[0]?.[1]?.body))).toEqual({ model: 'granite4.1:3b' })
  })

  it('keeps the download-source choice in device-local app settings and reads the Hugging Face source from main', async () => {
    let settings: Record<string, unknown> = { ollamaModelSource: { default: 'nowhere', overrides: { 'gemma4:12b': 'huggingface', 'x:1b': 'ftp' } } }
    initPlatformApi({
      readAppSettings: async () => settings,
      writeAppSettings: async (patch: Record<string, unknown>) => { settings = { ...settings, ...patch }; return { ok: true as const } },
      ollamaModelHuggingFaceSource: async () => ({ url: 'https://huggingface.co', custom: false }),
    } as unknown as PlatformApi)
    // A malformed default or override is dropped, not guessed.
    expect(await readOllamaModelSourceChoice()).toEqual({ default: 'ollama', overrides: { 'gemma4:12b': 'huggingface' } })
    await saveOllamaModelSourceChoice({ default: 'huggingface', overrides: {} })
    expect(await readOllamaModelSourceChoice()).toEqual({ default: 'huggingface', overrides: {} })
    expect(await readOllamaHuggingFaceSource()).toEqual({ url: 'https://huggingface.co', custom: false })
  })

  it('offline: the pull is not asked of main, and it starts when the connection comes back', async () => {
    reportOsReachability('offline')
    const { api } = fakeOwner(async () => ({ ok: true }))
    const pull = pullOllamaModel('granite4.1:3b', 'http://localhost:11434')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(api.ollamaModelPull).not.toHaveBeenCalled()
    reportOsReachability('online')
    await pull
    expect(api.ollamaModelPull).toHaveBeenCalledTimes(1)
    resetReachabilityForTests()
  })
})
