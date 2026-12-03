// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { modelSelectKey } from '../services/ai'
import { setDeviceClass } from './deviceClass'
import { computeAvailableModels } from './availableModels'
import type { ModelConfig } from '../domain/types'

const mlxSelected: ModelConfig = { provider: 'mlx', model: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit' }
const remoteMacModel: ModelConfig = { provider: 'ollama', model: 'llama3.2:3b', baseUrl: 'http://alexs-mac.local:11434' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('computeAvailableModels on a mobile host without local inference (Android MVP)', () => {
  function stubAndroidLikeHost() {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      isPluginAvailable: (name: string) => name === 'PoutineVault' || name === 'Keyboard',
    })
  }

  it('hides MLX entries and keeps only remote endpoints', () => {
    stubAndroidLikeHost()
    const models = computeAvailableModels({
      selectedModel: remoteMacModel,
      configuredOllamaModels: [],
      mlxModels: [{ id: mlxSelected.model }],
      ollamaInventory: null,
      remoteOllamaModels: [],
    })
    expect(models.some((model) => model.provider === 'mlx')).toBe(false)
    // The manually configured remote Ollama base URL remains the fallback.
    expect(models).toContainEqual(remoteMacModel)
  })

  it('drops a dangling MLX selection instead of offering local inference', () => {
    stubAndroidLikeHost()
    const models = computeAvailableModels({
      selectedModel: mlxSelected,
      configuredOllamaModels: [],
      mlxModels: [],
      ollamaInventory: null,
      remoteOllamaModels: [],
    })
    expect(models.some((model) => model.provider === 'mlx')).toBe(false)
  })
})

describe('computeAvailableModels with remote (paired Mac) Ollama', () => {
  it('offers remote ollama models alongside MLX on mobile', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const models = computeAvailableModels({
      selectedModel: mlxSelected,
      configuredOllamaModels: [{ provider: 'ollama', model: 'llama3.3:70b' }],
      configuredRemoteModels: [{ provider: 'anthropic', model: 'claude-sonnet-4-6' }],
      mlxModels: [{ id: mlxSelected.model }],
      ollamaInventory: null,
      remoteOllamaModels: [remoteMacModel],
    })
    expect(models).toContainEqual(remoteMacModel)
    expect(models).toContainEqual(mlxSelected)
    // Local-only Ollama and remote API models stay desktop-only.
    expect(models.some((model) => model.model === 'llama3.3:70b')).toBe(false)
    expect(models.some((model) => model.provider === 'anthropic')).toBe(false)
  })

  it('keeps a selected remote ollama model in the mobile picker after the peer disappears', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const models = computeAvailableModels({
      selectedModel: remoteMacModel,
      configuredOllamaModels: [],
      mlxModels: [],
      ollamaInventory: null,
      remoteOllamaModels: [],
    })
    expect(models).toContainEqual(remoteMacModel)
  })

  it('keeps two paired Macs that serve the same model name', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const macA = { provider: 'ollama' as const, model: 'gemma4:12b', baseUrl: 'http://mac-a.local:11434' }
    const macB = { provider: 'ollama' as const, model: 'gemma4:12b', baseUrl: 'http://mac-b.local:11434' }
    const models = computeAvailableModels({
      selectedModel: mlxSelected,
      configuredOllamaModels: [],
      mlxModels: [{ id: mlxSelected.model }],
      ollamaInventory: null,
      remoteOllamaModels: [macA, macB],
    })
    expect(models).toContainEqual(macA)
    expect(models).toContainEqual(macB)
    expect(modelSelectKey(macA)).toBe('ollama:gemma4:12b@http://mac-a.local:11434')
    expect(modelSelectKey(macB)).toBe('ollama:gemma4:12b@http://mac-b.local:11434')
  })

  it('does not add remote ollama entries to the desktop picker', () => {
    vi.stubGlobal('__PLATFORM__', 'desktop')
    const models = computeAvailableModels({
      selectedModel: mlxSelected,
      configuredOllamaModels: [],
      mlxModels: [{ id: mlxSelected.model }],
      ollamaInventory: null,
      remoteOllamaModels: [remoteMacModel],
    })
    expect(models).not.toContainEqual(remoteMacModel)
  })
})

describe('computeAvailableModels on Windows', () => {
  afterEach(() => {
    setDeviceClass('mac')
  })

  it('hides MLX and Apple Foundation Models where those capabilities are off', () => {
    setDeviceClass('windows')
    vi.stubGlobal('__PLATFORM__', 'desktop')
    const models = computeAvailableModels({
      selectedModel: { provider: 'apple-fm', model: 'apple-fm' },
      configuredOllamaModels: [{ provider: 'ollama', model: 'gemma4:12b' }],
      configuredRemoteModels: [
        { provider: 'apple-fm', model: 'apple-fm' },
        { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        { provider: 'claude-code', model: 'claude-code' },
      ],
      mlxModels: [{ id: mlxSelected.model }],
      ollamaInventory: null,
    })
    expect(models.some((model) => model.provider === 'mlx')).toBe(false)
    expect(models.some((model) => model.provider === 'apple-fm')).toBe(false)
    expect(models).toContainEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(models).toContainEqual({ provider: 'anthropic', model: 'claude-sonnet-4-6' })
    expect(models).toContainEqual({ provider: 'claude-code', model: 'claude-code' })
  })
})
