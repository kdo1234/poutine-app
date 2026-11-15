import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OllamaModelInventory } from '../services/ai'
import { onDeviceModelCatalog } from '../domain/onDeviceModels'
import { useOnDeviceModels } from './useOnDeviceModels'

const studioInventory: OllamaModelInventory = {
  baseUrl: 'http://studio.local:11434',
  installed: [{ name: 'gemma4:26b', model: 'gemma4:26b' }],
  loaded: [{ name: 'gemma4:26b', model: 'gemma4:26b' }],
  checkedAt: '2026-10-22T00:00:00.000Z',
}

describe('useOnDeviceModels', () => {
  it('keeps another host\'s Downloaded and Loaded state off the settings host', () => {
    const mismatched = renderHook(() => useOnDeviceModels({
      platform: 'mac',
      ollamaBaseUrl: 'http://localhost:11434',
      ollamaInventory: studioInventory,
      onRefreshOllama: () => undefined,
      selectedModel: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://studio.local:11434' },
      embeddingModel: '',
    }))
    const foreign = mismatched.result.current.rows.find((row) => row.entry.id === 'gemma4:26b')
    expect(foreign?.status).toBe('notInstalled')
    expect(foreign?.statusLabel).toContain('http://studio.local:11434')
    expect(foreign?.actions.use).toBe(false)

    const matched = renderHook(() => useOnDeviceModels({
      platform: 'mac',
      ollamaBaseUrl: 'http://studio.local:11434/',
      ollamaInventory: studioInventory,
      onRefreshOllama: () => undefined,
      selectedModel: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://studio.local:11434' },
      embeddingModel: '',
    }))
    const local = matched.result.current.rows.find((row) => row.entry.id === 'gemma4:26b')
    expect(local).toMatchObject({ status: 'loaded', inUse: true, actions: { use: false } })
  })
})

describe('useOnDeviceModels Keep', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('stays kept after a relaunch (the kept digest is on this device)', () => {
    const entry = onDeviceModelCatalog().find((item) => item.runtime === 'ollama' && item.ollamaDigest)
    if (!entry) throw new Error('no Ollama catalog entry')
    const changed: OllamaModelInventory = {
      baseUrl: 'http://localhost:11434',
      installed: [{ name: entry.id, model: entry.id, digest: 'b'.repeat(64) }],
      loaded: [],
      checkedAt: '2026-10-22T00:00:00.000Z',
    }
    const mount = () => renderHook(() => useOnDeviceModels({
      platform: 'mac', ollamaBaseUrl: 'http://localhost:11434', ollamaInventory: changed, onRefreshOllama: () => undefined,
      selectedModel: { provider: 'openai', model: 'x' }, embeddingModel: '',
    }))
    const flagged = (hook: ReturnType<typeof mount>) => hook.result.current.rows.find((row) => row.entry.id === entry.id)
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) })
    const first = mount()
    expect(flagged(first)?.upstreamChanged).toBe(true)
    act(() => first.result.current.keepOllamaBuild(flagged(first) as NonNullable<ReturnType<typeof flagged>>))
    expect(flagged(first)?.upstreamChanged).toBeUndefined()
    expect(flagged(mount())?.upstreamChanged).toBeUndefined()
  })
})
