import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '../domain/types'
import type { OllamaModelInventory } from '../services/ai'
import { deferred } from '../test/recordFixtures'
import { useNoteActiveChatOllamaModel, useOllamaEmbeddingModels, useOllamaInventory } from './useOllamaInventory'

const listed = vi.hoisted(() => ({
  calls: [] as string[],
  handle: null as null | ((baseUrl?: string, signal?: AbortSignal) => Promise<OllamaModelInventory>),
}))

vi.mock(import('../services/ai'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ollamaEmbeddingModelNames: vi.fn(async (names: readonly string[]) => names.filter((name) => name.includes('embed'))),
    listOllamaModels: vi.fn(async (baseUrl?: string, signal?: AbortSignal) => {
      listed.calls.push(baseUrl ?? '')
      if (listed.handle) return listed.handle(baseUrl, signal)
      throw new Error(`Unable to connect to Ollama at ${baseUrl}: fetch failed`)
    }),
  }
})

const local: ModelConfig = { provider: 'ollama', model: 'qwen3:8b', baseUrl: 'http://localhost:11434' }
const studio: ModelConfig = { provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://studio.local:11434' }

describe('useOllamaInventory', () => {
  beforeEach(() => {
    listed.calls.length = 0
    listed.handle = null
  })

  it('marks only the host that failed as unavailable', async () => {
    const showServerConnectionError = vi.fn()
    const { result } = renderHook(() => useOllamaInventory({
      selectedModel: local,
      configuredOllamaModels: [],
      ollamaBaseUrl: 'http://localhost:11434',
      showServerConnectionError,
    }))

    await waitFor(() => expect(result.current.ollamaInventoryStatus).toBe('error'))
    expect(listed.calls).toEqual(['http://localhost:11434'])
    expect(result.current.ollamaModelAvailability(local).kind).toBe('unavailable')
    expect(result.current.ollamaModelAvailability(studio)).toMatchObject({
      kind: 'unknown',
      detail: 'Refresh Ollama models at http://studio.local:11434.',
    })
    expect(result.current.ollamaModelAvailability({ provider: 'anthropic', model: 'claude' }).kind).toBe('remote')
    expect(showServerConnectionError).toHaveBeenCalled()
  })

  it('keeps ollamaModelAvailability the same function across renders while the check is unchanged', async () => {
    const props = { selectedModel: local, configuredOllamaModels: [], ollamaBaseUrl: 'http://localhost:11434', showServerConnectionError: () => {} }
    const { result, rerender } = renderHook(() => useOllamaInventory(props))
    await waitFor(() => expect(result.current.ollamaInventoryStatus).toBe('error'))
    const first = result.current.ollamaModelAvailability
    rerender()
    expect(result.current.ollamaModelAvailability).toBe(first)
  })

  it('a slow inventory for the previous host does not replace the host asked later', async () => {
    const slow = deferred<OllamaModelInventory>()
    const fast = deferred<OllamaModelInventory>()
    listed.handle = (baseUrl) => (baseUrl?.includes('studio') ? fast.promise : slow.promise)
    const showServerConnectionError = vi.fn()
    const props = {
      selectedModel: local,
      configuredOllamaModels: [],
      ollamaBaseUrl: 'http://localhost:11434',
      showServerConnectionError,
    }
    const { result, rerender } = renderHook((next: typeof props) => useOllamaInventory(next), { initialProps: props })
    await waitFor(() => expect(listed.calls).toContain('http://localhost:11434'))
    rerender({ ...props, selectedModel: studio, ollamaBaseUrl: 'http://studio.local:11434' })
    await waitFor(() => expect(listed.calls).toContain('http://studio.local:11434'))
    const at = '2026-10-25T12:00:00.000Z'
    await act(async () => {
      fast.resolve({ baseUrl: 'http://studio.local:11434', installed: [{ name: 'gemma4:12b', model: 'gemma4:12b' }], loaded: [], checkedAt: at })
      slow.resolve({ baseUrl: 'http://localhost:11434', installed: [{ name: 'qwen3:8b', model: 'qwen3:8b' }], loaded: [], checkedAt: at })
    })
    expect(result.current.ollamaInventory?.baseUrl).toBe('http://studio.local:11434')
    expect(result.current.ollamaModelAvailability(studio).kind).toBe('installed')
  })

  it('asks the active chat saved host, not the global model, and drops the stale global answer', async () => {
    const slow = deferred<OllamaModelInventory>()
    const fast = deferred<OllamaModelInventory>()
    listed.handle = (baseUrl) => (baseUrl?.includes('studio') ? fast.promise : slow.promise)
    const showServerConnectionError = vi.fn()
    const { result } = renderHook(() => useOllamaInventory({
      selectedModel: local,
      configuredOllamaModels: [],
      ollamaBaseUrl: 'http://localhost:11434',
      showServerConnectionError,
    }))
    await waitFor(() => expect(listed.calls).toEqual(['http://localhost:11434']))
    act(() => { result.current.rememberSavedOllamaModel(studio) })
    await waitFor(() => expect(listed.calls).toContain('http://studio.local:11434'))
    const at = '2026-10-25T12:00:00.000Z'
    await act(async () => {
      fast.resolve({ baseUrl: 'http://studio.local:11434', installed: [{ name: 'gemma4:12b', model: 'gemma4:12b' }], loaded: [], checkedAt: at })
      slow.resolve({ baseUrl: 'http://localhost:11434', installed: [{ name: 'qwen3:8b', model: 'qwen3:8b' }], loaded: [], checkedAt: at })
    })
    expect(result.current.ollamaInventory?.baseUrl).toBe('http://studio.local:11434')
    act(() => { result.current.rememberSavedOllamaModel({ provider: 'anthropic', model: 'claude' }) })
    await waitFor(() => expect(listed.calls.at(-1)).toBe('http://localhost:11434'))
    expect(listed.calls.filter((url) => url.includes('studio'))).toEqual(['http://studio.local:11434'])
  })

  it('uses the focused chat host on the render that learns it', async () => {
    const at = '2026-10-25T12:00:00.000Z'
    listed.handle = async (baseUrl) => ({ baseUrl: baseUrl ?? '', installed: [], loaded: [], checkedAt: at })
    const { result } = renderHook(() => {
      const inventory = useOllamaInventory({
        selectedModel: local,
        configuredOllamaModels: [],
        ollamaBaseUrl: 'http://localhost:11434',
        showServerConnectionError: vi.fn(),
      })
      useNoteActiveChatOllamaModel('chat:chat_a', '', () => studio, inventory.chatOllamaModel, inventory.rememberSavedOllamaModel)
      return inventory
    })
    await waitFor(() => expect(result.current.ollamaInventory?.baseUrl).toBe('http://studio.local:11434'))
    expect(listed.calls).toContain('http://studio.local:11434')
    expect(result.current.chatOllamaModel).toEqual(studio)
  })
})

describe('useNoteActiveChatOllamaModel', () => {
  it('notes the focused chat saved Ollama model, not another chat or a non-Ollama pin', () => {
    const noted: Array<ModelConfig | null> = []
    const note = (model: ModelConfig | null) => { noted.push(model) }
    const saved: Record<string, ModelConfig | null> = {
      chat_a: studio,
      chat_b: local,
      chat_api: { provider: 'anthropic', model: 'claude' },
    }
    const { rerender } = renderHook(
      ({ focused, active, current }: { focused: string; active: string; current: ModelConfig | null }) => useNoteActiveChatOllamaModel(
        focused,
        active,
        (chatId) => saved[chatId] ?? null,
        current,
        note,
      ),
      { initialProps: { focused: 'chat:chat_a', active: 'chat:chat_b', current: null as ModelConfig | null } },
    )
    expect(noted).toEqual([studio])
    rerender({ focused: 'note:1', active: 'chat:chat_b', current: studio })
    expect(noted).toEqual([studio, local])
    rerender({ focused: 'chat:chat_api', active: 'chat:chat_b', current: local })
    expect(noted).toEqual([studio, local, null])
    rerender({ focused: 'settings', active: 'tasks', current: null })
    expect(noted).toEqual([studio, local, null])
  })
})

describe('useOllamaEmbeddingModels (J6-3)', () => {
  it('lists only the installed models the server says can embed', async () => {
    const inventory = { baseUrl: 'http://localhost:11434', installed: [{ name: 'qwen3:8b' }, { name: 'nomic-embed-text' }], loaded: [], checkedAt: '2026-10-25T12:00:00.000Z' } as never
    const { result } = renderHook(() => useOllamaEmbeddingModels(inventory))
    expect(result.current).toEqual([])
    await waitFor(() => expect(result.current).toEqual(['nomic-embed-text']))
    expect(renderHook(() => useOllamaEmbeddingModels(null)).result.current).toEqual([])
  })
})
