import { render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComponentsSettings } from '../components/ComponentsSettings'
import type { ModelConfig } from '../domain/types'
import type { OllamaModelInventory } from '../services/aiCore'
import { initPlatformApi } from '../platform/platformApi'
import type { ComponentRow, ComponentsPaneStatus } from '../platform/componentPlatformTypes'
import { testPlatformApi } from '../test/testPlatformApi'
import { useModelReadinessReason } from './useModelReadiness'
import { createAppleFoundationModelsLlmEngine } from '../services/engines/appleFoundationModelsLlmEngine'
import { clearEngineRegistryForTests, registerLlmEngine } from '../services/engines/engineRegistry'

vi.mock('../services/apiKeys', () => ({ apiKeyStatus: vi.fn(async () => ({})) }))

const checkedAt = '2026-11-01T10:00:00.000Z'
const none = { install: false, update: false, remove: false, cancel: false, verify: false, showInFinder: false, checkAgain: false }
const ollamaModel = { id: 'm', label: 'Llama', provider: 'ollama', model: 'llama3', baseUrl: 'http://127.0.0.1:11434' } as unknown as ModelConfig

function paneStatus(state: ComponentRow['state']): ComponentsPaneStatus {
  const row: ComponentRow = { id: 'ollama-app', label: 'Ollama', group: 'external', purpose: 'p', kind: 'external', state, source: 'Installed by you', queued: false, actions: none }
  return { rows: [row], queue: { waiting: [] }, running: {}, checkedAt }
}

function install(status: ComponentsPaneStatus) {
  initPlatformApi(testPlatformApi({ componentsPaneStatus: vi.fn(async () => status), onComponentsChanged: vi.fn(() => () => undefined) }))
}

afterEach(() => {
  initPlatformApi(null as never)
  clearEngineRegistryForTests()
})

describe('model readiness and the Components pane agree on Ollama', () => {
  const external = { state: 'external' as const, version: '0.3', path: '/x' }
  it.each([
    ['unreachable, app installed', external, { loadError: 'Ollama is not running.' }, /Unreachable \(Ollama is not running\.\)/, /^Ollama is unreachable\. Ollama is not running\.$/],
    ['running', external, {}, /^Running/, /^$/],
    ['app not installed', { state: 'not-installed' as const }, { loadError: 'Ollama is not running.' }, /^Not set up/, /^Ollama is not set up\./],
  ])('%s', async (_name, state, inventoryPart, paneText, reasonPattern) => {
    install(paneStatus(state))
    const inventory: OllamaModelInventory = { baseUrl: 'http://127.0.0.1:11434', installed: [], loaded: [], checkedAt, ...inventoryPart }
    render(<ComponentsSettings ollamaInventory={inventory} vaultPath="/vault" />)
    await waitFor(() => expect(screen.getAllByText(paneText).length).toBeGreaterThan(0))
    // The shell's own inventory error would say "unavailable"; the picker follows the status instead.
    const { result } = renderHook(() => useModelReadinessReason(() => (inventory.loadError ? 'Ollama is unavailable for "llama3".' : ''), inventory))
    await waitFor(() => expect(result.current(ollamaModel)).toMatch(reasonPattern))
  })
})

describe('the picker shows Apple Foundation Models as unavailable with the engine reason', () => {
  const appleModel = { id: 'a', label: 'Apple', provider: 'apple-fm', model: 'apple-fm' } as unknown as ModelConfig
  it.each([
    ['no bridge', null, /^Apple Foundation Models is not available on this device\./],
    ['device not eligible', { available: false, reason: 'deviceNotEligible' }, /^Apple Intelligence is not supported on this device\./],
    ['Apple Intelligence off', { available: false, reason: 'appleIntelligenceNotEnabled' }, /^Turn on Apple Intelligence in Settings/],
    ['model downloading', { available: false, reason: 'modelNotReady' }, /^The on-device model is still downloading\./],
    ['available', { available: true }, /^$/],
  ])('%s', async (_name, availability, pattern) => {
    if (availability) registerLlmEngine(createAppleFoundationModelsLlmEngine({ availability: async () => availability, respond: vi.fn() }))
    const { result } = renderHook(() => useModelReadinessReason(() => ''))
    await waitFor(() => expect(result.current(appleModel)).toMatch(pattern))
  })
})
