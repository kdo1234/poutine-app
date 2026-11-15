import { afterEach, describe, expect, it, vi } from 'vitest'
import { noteHostPower, resetPowerSourceForTests } from '../domain/powerState'
import {
  createOllamaResidencyGuard,
  currentOllamaKeepAlive,
  isEmbeddingModelName,
  ollamaKeepAliveFor,
} from './ollamaResidency'

describe('ollama keep-alive by power source', () => {
  afterEach(() => {
    resetPowerSourceForTests()
  })

  it('keeps models resident for 30 min on AC and 5 min on battery or when power is unknown', () => {
    expect(ollamaKeepAliveFor('ac')).toBe('30m')
    expect(ollamaKeepAliveFor('battery')).toBe('5m')
    expect(ollamaKeepAliveFor('unknown')).toBe('5m')
  })

  it('uses the 5 min keep-alive when the host power source is unknown', () => {
    resetPowerSourceForTests()
    expect(currentOllamaKeepAlive()).toBe('5m')
    expect(currentOllamaKeepAlive()).toBe(ollamaKeepAliveFor('unknown'))
  })

  it('tracks the host power source for requests', () => {
    noteHostPower('battery')
    expect(currentOllamaKeepAlive()).toBe('5m')
    noteHostPower('ac')
    expect(currentOllamaKeepAlive()).toBe('30m')
  })
})

describe('one-model-loaded guardrail', () => {
  it('recognises embedding models so they are not evicted by chat', () => {
    expect(isEmbeddingModelName('nomic-embed-text:latest')).toBe(true)
    expect(isEmbeddingModelName('qwen3-embedding:0.6b')).toBe(true)
    expect(isEmbeddingModelName('embeddinggemma')).toBe(true)
    expect(isEmbeddingModelName('qwen3.6:27b')).toBe(false)
  })

  it('unloads other resident chat models before switching, once per switch', async () => {
    const listLoaded = vi.fn(async () => ['qwen3.6:27b', 'nomic-embed-text:latest', 'gemma4:26b'])
    const unload = vi.fn(async () => undefined)
    const guard = createOllamaResidencyGuard({ listLoaded, unload })
    await guard.beforeRequest('gemma4:26b', 'http://localhost:11434')
    expect(unload).toHaveBeenCalledTimes(1)
    expect(unload).toHaveBeenCalledWith('qwen3.6:27b', 'http://localhost:11434')
    await guard.beforeRequest('gemma4:26b', 'http://localhost:11434')
    expect(listLoaded).toHaveBeenCalledTimes(1)
    await guard.beforeRequest('qwen3.6:27b', 'http://localhost:11434')
    expect(listLoaded).toHaveBeenCalledTimes(2)
    expect(unload).toHaveBeenLastCalledWith('gemma4:26b', 'http://localhost:11434')
  })

  it('never evicts on a remote Ollama, for embedding requests, or when the check fails', async () => {
    const unload = vi.fn(async () => undefined)
    const guard = createOllamaResidencyGuard({ listLoaded: async () => ['a', 'b'], unload })
    await guard.beforeRequest('a', 'http://192.168.1.20:11434')
    await guard.beforeRequest('nomic-embed-text', 'http://localhost:11434')
    expect(unload).not.toHaveBeenCalled()
    const failing = createOllamaResidencyGuard({ listLoaded: async () => { throw new Error('down') }, unload })
    await expect(failing.beforeRequest('a', 'http://localhost:11434')).resolves.toBeUndefined()
  })
})
