import { afterEach, describe, expect, it, vi } from 'vitest'
import { isLanRemoteOllamaModel, isPairedMacOllamaModel, modelAvailabilityError, remoteModelReadinessError, modelOptionLabel, modelShortName, modelUsageLabel, noteDesktopMlxLmProbe, resetMlxAvailabilityForTests, setMlxCatalogStatus } from './modelAvailability'
import { harnessStaticModels, isMacDesktopHarness, isPersistedHarness, isProviderKind, providerLocality } from './harnessRegistry'
import type { ProviderKind } from './types'

afterEach(() => {
  resetMlxAvailabilityForTests()
  vi.unstubAllGlobals()
})

describe('modelOptionLabel', () => {
  it('labels MLX models with the registry name', () => {
    const label = modelOptionLabel(
      { provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' },
      [{ id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3-4B-4bit', state: 'installed' }],
      vi.fn(),
    )

    expect(label).toBe('MLX · Qwen3-4B-4bit')
  })

  it('uses the registry name for uncataloged selected MLX models', () => {
    const label = modelOptionLabel(
      { provider: 'mlx', model: 'custom/model' },
      [],
      vi.fn(),
    )

    expect(label).toBe('MLX · custom/model')
  })
})

describe('paired Mac Ollama models (encrypted LAN relay)', () => {
  const pairedModel = { provider: 'ollama' as const, model: 'llama3.2:3b', baseUrl: 'poutine-paired-ollama://mac_alex' }
  const lanServer = { provider: 'ollama' as const, model: 'llama3.2:3b', baseUrl: 'http://studio.local:11434' }

  it('labels a paired Mac model with a (Mac) suffix and no local availability', () => {
    const availability = vi.fn()
    expect(modelOptionLabel(pairedModel, [], availability)).toBe('Ollama · llama3.2:3b (Mac)')
    expect(availability).not.toHaveBeenCalled()
  })

  it('shows another machine\'s Ollama by its URL, without the (Mac) suffix', () => {
    const availability = vi.fn()
    expect(modelOptionLabel(lanServer, [], availability)).toBe('Ollama · llama3.2:3b · http://studio.local:11434')
    expect(availability).not.toHaveBeenCalled()
  })

  it('keeps the local availability suffix for localhost ollama models', () => {
    const availability = vi.fn().mockReturnValue({ kind: 'installed', label: 'installed', detail: '' })
    expect(modelOptionLabel({ provider: 'ollama', model: 'llama3.2:3b', baseUrl: 'http://localhost:11434' }, [], availability)).toBe('Ollama · llama3.2:3b · http://localhost:11434 · installed')
  })

  it('does not report a local-inventory availability error for remote models', () => {
    const availability = vi.fn().mockReturnValue({ kind: 'missing', label: 'missing', detail: '' })
    expect(modelAvailabilityError(pairedModel, [], availability)).toBe('')
    expect(isLanRemoteOllamaModel(pairedModel)).toBe(true)
    expect(isPairedMacOllamaModel(pairedModel)).toBe(true)
    expect(isPairedMacOllamaModel(lanServer)).toBe(false)
    expect(isLanRemoteOllamaModel({ provider: 'ollama', model: 'llama3.2:3b' })).toBe(false)
    expect(isLanRemoteOllamaModel({ provider: 'ollama', model: 'llama3.2:3b', baseUrl: 'http://127.0.0.1:11434' })).toBe(false)
  })
})

describe('the paired Mac goes away (E4)', () => {
  const remoteModel = { provider: 'ollama' as const, model: 'qwen3.6:27b', baseUrl: 'poutine-paired-ollama://mac_alex' }
  const installed = [
    { id: 'mlx-community/Qwen3.5-2B-4bit', displayName: 'Qwen3.5-2B-4bit', state: 'installed' },
    { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3-4B-4bit', state: 'notInstalled' },
  ]

  it('explains the Mac is unreachable and offers a downloaded on-device model', () => {
    const message = modelAvailabilityError(remoteModel, installed, vi.fn(), [])
    expect(message).toMatch(/Mac that runs "qwen3\.6:27b" isn't reachable/)
    expect(message).toMatch(/on-device model "Qwen3\.5-2B-4bit"/)
  })

  it('points at downloading an on-device model when none is downloaded', () => {
    const message = modelAvailabilityError(remoteModel, installed.map((entry) => ({ ...entry, state: 'notInstalled' })), vi.fn(), [])
    expect(message).toMatch(/isn't reachable/)
    expect(message).toMatch(/Download an on-device model in Settings/)
  })

  it('is fine while the Mac still shares the model', () => {
    expect(modelAvailabilityError(remoteModel, installed, vi.fn(), [remoteModel])).toBe('')
  })
})

describe('desktop MLX before mlx-lm is installed', () => {
  const mlx = { provider: 'mlx' as const, model: 'mlx-community/Qwen3-4B-4bit' }
  const installed = [{ id: mlx.model, displayName: 'Qwen3-4B-4bit', state: 'installed' }]

  it('does not treat a static installed catalog entry as ready when mlx-lm has not been probed', () => {
    const message = modelAvailabilityError(mlx, installed, vi.fn())
    expect(message).not.toBe('')
    expect(message).toMatch(/MLX chat is not installed on this Mac/)
    expect(message).not.toMatch(/add a cloud API/)
  })

  it('treats that entry as ready once the mlx-lm probe succeeds', () => {
    noteDesktopMlxLmProbe(true)
    expect(modelAvailabilityError(mlx, installed, vi.fn())).toBe('')
  })

  it('still treats a downloaded on-device model as ready on mobile without an mlx-lm probe', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(modelAvailabilityError(mlx, installed, vi.fn())).toBe('')
  })
})

describe('an empty on-device list', () => {
  const mlx = { provider: 'mlx' as const, model: 'mlx-community/Qwen3.5-2B-4bit' }

  it('does not tell the user to add a cloud API while the list is still loading', () => {
    const message = modelAvailabilityError(mlx, [], vi.fn(), undefined, 'loading')
    expect(message).not.toMatch(/add a cloud API/)
    expect(message).not.toBe('On-device MLX is not available on this device or simulator.')
    expect(modelAvailabilityError(mlx, [], vi.fn())).not.toMatch(/add a cloud API/)
  })

  it('uses the Settings sentence when the list is unavailable', () => {
    setMlxCatalogStatus('unavailable')
    expect(modelAvailabilityError(mlx, [], vi.fn())).toBe('On-device MLX is not available on this device or simulator.')
  })
})

describe('OpenAI-compatible endpoint naming', () => {
  it('labels the generic endpoint "OpenAI-compatible", not its stored id', () => {
    const label = modelOptionLabel({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://localhost:4000/v1' }, [], vi.fn())
    expect(label).toBe('OpenAI-compatible · qwen')
    expect(isProviderKind('openaiCompatible')).toBe(true)
    expect(isProviderKind('litellm')).toBe(false)
  })
})

describe('provider locality and model names', () => {
  it('classifies every provider, with Ollama, MLX and Apple Foundation Models the only local ones', () => {
    const providers: ProviderKind[] = ['openai', 'openaiCompatible', 'ollama', 'mlx', 'anthropic', 'azure', 'claude-code', 'copilot', 'codex', 'agent', 'apple-fm']
    expect(providers.filter((provider) => providerLocality[provider] === 'remote').sort()).toEqual(['agent', 'anthropic', 'azure', 'claude-code', 'codex', 'copilot', 'openai', 'openaiCompatible'])
    expect(providers.filter((provider) => providerLocality[provider] === 'local').sort()).toEqual(['apple-fm', 'mlx', 'ollama'])
    // The harness registry: the Mac-only harnesses, the saved-as-is set, and the harnesses that are their own model.
    expect(providers.filter(isMacDesktopHarness).sort()).toEqual(['agent', 'claude-code', 'codex', 'copilot'])
    expect(providers.filter(isPersistedHarness).sort()).toEqual(['agent', 'anthropic', 'apple-fm', 'azure', 'claude-code', 'codex', 'copilot', 'openai', 'openaiCompatible'])
    expect(harnessStaticModels().map((model) => model.provider).sort()).toEqual(['agent', 'apple-fm', 'claude-code', 'codex', 'copilot'])
  })

  it('shows a vendor/name id by its name only, and labels usage as provider · name', () => {
    expect(modelShortName({ provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' })).toBe('Qwen3-4B-4bit')
    expect(modelShortName({ provider: 'ollama', model: 'llama3.2:3b' })).toBe('llama3.2:3b')
    expect(modelShortName({ provider: 'ollama', model: 'vendor/' })).toBe('vendor/')
    expect(modelUsageLabel({ provider: 'anthropic', model: 'claude-sonnet' })).toBe('Anthropic · claude-sonnet')
    expect(modelUsageLabel({ provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' })).toBe('MLX · Qwen3-4B-4bit')
    expect(modelUsageLabel({ provider: 'openaiCompatible', model: 'qwen' })).toBe('OpenAI-compatible · qwen')
  })
})

describe('remoteModelReadinessError (B3)', () => {
  const ready = { providerKeys: { anthropic: true, openai: true, azure: true }, codingAgentsAvailable: true }
  it.each([
    ['a hosted provider with no saved key names the setup step', { provider: 'anthropic', model: 'm' }, { ...ready, providerKeys: { anthropic: false } }, /Anthropic API key is not set. Add it in Settings under API Keys/],
    ['an OpenAI model with no key', { provider: 'openai', model: 'm' }, { ...ready, providerKeys: { openai: false } }, /OpenAI API key is not set/],
    ['Claude Code where the agent bridge does not exist', { provider: 'claude-code', model: 'claude-code' }, { ...ready, codingAgentsAvailable: false }, /^Claude Code is only available in the Mac desktop app/],
    ['Codex where the agent bridge does not exist', { provider: 'codex', model: 'codex' }, { ...ready, codingAgentsAvailable: false }, /^OpenAI Codex is only available/],
    ['the Python agent where the agent bridge does not exist', { provider: 'agent', model: 'poutine-agent-python' }, { ...ready, codingAgentsAvailable: false }, /^Poutine Agent \(Python\) is only available in the Mac desktop app/],
  ] as const)('%s', (_name, model, input, message) => {
    expect(remoteModelReadinessError(model, input)).toMatch(message)
  })
  it.each([
    ['a key that is saved', { provider: 'anthropic', model: 'm' }, ready],
    ['a key whose state is unknown', { provider: 'anthropic', model: 'm' }, { ...ready, providerKeys: {} }],
    ['an OpenAI-compatible endpoint with no key', { provider: 'openaiCompatible', model: 'm' }, { ...ready, providerKeys: { openaiCompatible: false } }],
    ['a local model', { provider: 'ollama', model: 'm' }, { ...ready, providerKeys: { ollama: false }, codingAgentsAvailable: false }],
    ['Claude Code on the Mac app', { provider: 'claude-code', model: 'claude-code' }, ready],
    ['the Python agent on the Mac app', { provider: 'agent', model: 'poutine-agent-python' }, ready],
    ['Codex on a simulated Windows host when the bridge exists', { provider: 'codex', model: 'codex' }, { ...ready, codingAgentHost: 'windows' as const }],
  ] as const)('lets %s send', (_name, model, input) => {
    expect(remoteModelReadinessError(model, input)).toBe('')
  })

  it('does not read win32: a bridge with no reported host stays the Mac app (R10b)', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      expect(remoteModelReadinessError({ provider: 'claude-code', model: 'claude-code' }, ready)).toBe('')
      expect(remoteModelReadinessError({ provider: 'codex', model: 'codex' }, ready)).toBe('')
      expect(remoteModelReadinessError({ provider: 'copilot', model: 'copilot' }, ready)).toBe('')
    } finally {
      if (descriptor) Object.defineProperty(process, 'platform', descriptor)
    }
  })

  it('refuses Claude Code and Copilot on a simulated Windows host, and a missing CLI', () => {
    expect(remoteModelReadinessError(
      { provider: 'claude-code', model: 'claude-code' },
      { ...ready, codingAgentHost: 'windows' },
    )).toMatch(/^Claude Code is not available on Windows until it runs in a sandbox\. Pick another model/)
    expect(remoteModelReadinessError(
      { provider: 'copilot', model: 'copilot' },
      { ...ready, codingAgentHost: 'windows' },
    )).toMatch(/^GitHub Copilot is not available on Windows until it runs in a sandbox/)
    expect(remoteModelReadinessError(
      { provider: 'codex', model: 'codex' },
      { ...ready, codingAgentInstalled: false },
    )).toMatch(/^The OpenAI Codex CLI is not installed\./)
    expect(modelOptionLabel({ provider: 'claude-code', model: 'claude-code' }, [])).toBe('Claude')
    expect(modelOptionLabel({ provider: 'copilot', model: 'copilot' }, [])).toBe('Copilot')
    expect(modelOptionLabel({ provider: 'codex', model: 'codex' }, [])).toBe('Codex')
  })
})
