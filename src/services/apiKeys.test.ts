import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import {
  apiKeysAvailable,
  apiKeyStatus,
  deleteApiKey,
  reinstallProviderKeyLabel,
  reinstallProviderKeys,
  setApiKey,
} from './apiKeys'
import { testPlatformApi } from '../test/testPlatformApi'

/** Fake of the purpose-scoped secret IPC: it can save/delete/report, never read back. */
function installScopedSecrets(store: Map<string, string>) {
  const api = {
    providerKeyStatus: vi.fn(async () => ({
      anthropic: store.has('apiKey_anthropic'),
      openai: store.has('apiKey_openai'),
      azure: store.has('apiKey_azure'),
      openaiCompatible: store.has('apiKey_openaiCompatible'),
    })),
    setProviderKey: vi.fn(async (provider: string, value: string) => {
      store.set(`apiKey_${provider}`, value)
      return { ok: true as const }
    }),
    deleteProviderKey: vi.fn(async (provider: string) => {
      store.delete(`apiKey_${provider}`)
      return { ok: true as const }
    }),
  }
  initPlatformApi(testPlatformApi(api))
  return api
}

describe('apiKeys service', () => {
  afterEach(() => {
    initPlatformApi(null as never)
  })

  it('saves, reports and deletes provider keys without ever reading one back', async () => {
    const store = new Map<string, string>()
    installScopedSecrets(store)

    expect(apiKeysAvailable()).toBe(true)
    await setApiKey('anthropic', '  sk-ant-secret  ')
    expect(store.get('apiKey_anthropic')).toBe('sk-ant-secret')
    expect(await apiKeyStatus()).toMatchObject({ anthropic: true, openai: false })

    await deleteApiKey('anthropic')
    expect(store.has('apiKey_anthropic')).toBe(false)
    expect(await apiKeyStatus()).toMatchObject({ anthropic: false })
  })

  it('exposes no API that returns a stored key', async () => {
    const module = await import('./apiKeys')
    expect(Object.keys(module)).not.toEqual(expect.arrayContaining(['getApiKey']))
    expect(Object.keys(module)).not.toEqual(expect.arrayContaining(['apiKeyForProvider']))
  })

  it('reports unavailable and refuses writes without secure storage (mobile stub)', async () => {
    initPlatformApi(testPlatformApi({}))
    expect(apiKeysAvailable()).toBe(false)
    expect(await apiKeyStatus()).toEqual({})
    await expect(setApiKey('anthropic', 'sk-x')).rejects.toThrow('Secure key storage is not available')
  })

  it('rejects empty keys', async () => {
    installScopedSecrets(new Map())
    await expect(setApiKey('anthropic', '   ')).rejects.toThrow('API key is empty')
  })

  it('lists and settles a reinstall through the one bridge method, and does nothing without it', async () => {
    const reinstall = vi.fn(async () => ({ prompt: true, accounts: ['apiKey_anthropic'] }))
    initPlatformApi(testPlatformApi({ reinstallProviderKeys: reinstall }))
    expect(await reinstallProviderKeys()).toEqual({ prompt: true, accounts: ['apiKey_anthropic'] })
    await reinstallProviderKeys({ removing: [] })
    expect(reinstall).toHaveBeenLastCalledWith({ removing: [] })
    expect(reinstallProviderKeyLabel('apiKey_openai')).toBe('OpenAI')
    expect(reinstallProviderKeyLabel('component_source_huggingface')).toBeNull()
    expect(reinstallProviderKeyLabel('poutine.deviceId')).toBeNull()

    initPlatformApi(testPlatformApi({}))
    expect(await reinstallProviderKeys()).toEqual({ prompt: false, accounts: [] })
    await expect(reinstallProviderKeys({ removing: ['apiKey_anthropic'] })).rejects.toThrow('Secure key storage is not available')
  })
})

describe('API key provider labels', () => {
  it('calls the generic endpoint "OpenAI-compatible endpoint", not LiteLLM', async () => {
    const { apiKeyProviders } = await import('./apiKeys')
    const generic = apiKeyProviders.find((entry) => entry.provider === 'openaiCompatible')
    expect(generic?.label).toBe('OpenAI-compatible endpoint')
    expect(apiKeyProviders.some((entry) => /litellm/i.test(`${entry.label} ${entry.hint}`))).toBe(false)
  })
})
