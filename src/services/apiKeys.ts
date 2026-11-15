/**
 * Provider API key storage.
 *
 * Keys are stored app-locally in the Electron main process (async
 * `safeStorage`, ciphertext under userData — electron/secretStore.ts) through
 * purpose-scoped IPC (electron/secretIpc.ts). The renderer can save, delete
 * and ask whether a key is saved, but can NEVER read a key back: model calls
 * that need one are sent by main (electron/providerRelay.ts), so provider
 * keys never enter the renderer. Keys are NEVER written to the vault or any
 * synced settings surface.
 *
 * iOS keeps them in the Keychain through PoutineProvider (ios/PoutinePlugins), with the
 * same save/delete/status calls, plus "Test key" (`testProviderKey`). A reinstall's
 * Keep/Remove list is `reinstallProviderKeys` and never returns a key.
 */
import { platformApi, platformCapability, platformMethod } from '../platform/platformApi'
import type { ProviderKind } from '../domain/types'
import type { ProviderKeyTestResult } from '../domain/providerApiKeys'

export type ApiKeyProviderInfo = {
  provider: ProviderKind
  label: string
  hint: string
}

/** Providers whose requests carry a stored API key. */
export const apiKeyProviders: ApiKeyProviderInfo[] = [
  { provider: 'anthropic', label: 'Anthropic', hint: 'Used for Claude models via api.anthropic.com.' },
  { provider: 'openai', label: 'OpenAI', hint: 'Used for OpenAI models via api.openai.com.' },
  { provider: 'azure', label: 'Azure OpenAI', hint: 'Used as the api-key header for Azure OpenAI deployments.' },
  { provider: 'openaiCompatible', label: 'OpenAI-compatible endpoint', hint: 'Sent as a bearer token to the OpenAI-compatible base URL configured for the model.' },
]

const keyedProviders = new Set<ProviderKind>(['anthropic', 'openai', 'azure', 'openaiCompatible'])

export function providerUsesApiKey(provider: ProviderKind): boolean {
  return keyedProviders.has(provider)
}

/** True when the current platform can store secrets (Electron desktop). */
export function apiKeysAvailable(): boolean {
  const api = platformApi()
  return Boolean(api?.setProviderKey && api.providerKeyStatus)
}

/** Which providers have a saved key. Never returns key values. */
export async function apiKeyStatus(): Promise<Partial<Record<ProviderKind, boolean>>> {
  const api = platformApi()
  if (!api?.providerKeyStatus) return {}
  return api.providerKeyStatus()
}

/** True where a key is bound to the endpoint it is saved with (iOS, which lists leftover keys on reinstall), so Azure and OpenAI-compatible keys need one. The Mac reads the endpoint from the model settings. */
export function providerKeyNeedsEndpoint(provider: ProviderKind): boolean {
  return (provider === 'azure' || provider === 'openaiCompatible') && Boolean(platformMethod('reinstallProviderKeys'))
}

/** True where "Test key" can run. */
export function apiKeyTestAvailable(): boolean {
  return Boolean(platformCapability('secureKeyStorage')?.testProviderKey)
}

/** One minimal request with the saved key. The result is typed; the key is never returned. */
export async function testApiKey(provider: ProviderKind): Promise<ProviderKeyTestResult> {
  const api = platformApi()
  if (!api?.testProviderKey || !providerUsesApiKey(provider)) return { kind: 'unreachable', reason: 'Testing a key is not available on this platform.' }
  return api.testProviderKey(provider)
}

const keyChangeListeners = new Set<() => void>()

/** Calls `listener` after a key is saved or deleted in this window; returns the unsubscribe. */
export function subscribeApiKeyChanges(listener: () => void): () => void {
  keyChangeListeners.add(listener)
  return () => { keyChangeListeners.delete(listener) }
}

function notifyApiKeyChanged(): void {
  for (const listener of [...keyChangeListeners]) listener()
}

export async function setApiKey(provider: ProviderKind, value: string, endpoint?: string): Promise<void> {
  if (!providerUsesApiKey(provider)) throw new Error(`Provider ${provider} does not use an API key.`)
  const api = platformApi()
  if (!api?.setProviderKey) throw new Error('Secure key storage is not available on this platform.')
  const trimmed = value.trim()
  if (!trimmed) throw new Error('API key is empty.')
  const bound = endpoint?.trim()
  if (providerKeyNeedsEndpoint(provider) && !bound) throw new Error('Enter the endpoint this key is for.')
  await (bound ? api.setProviderKey(provider, trimmed, bound) : api.setProviderKey(provider, trimmed))
  notifyApiKeyChanged()
}

export async function deleteApiKey(provider: ProviderKind): Promise<void> {
  if (!providerUsesApiKey(provider)) return
  const api = platformApi()
  if (!api?.deleteProviderKey) throw new Error('Secure key storage is not available on this platform.')
  await api.deleteProviderKey(provider)
  notifyApiKeyChanged()
}

const providerAccountPrefix = 'apiKey_'

/** The settings label for a leftover `apiKey_<provider>` account, or null when it is not one. */
export function reinstallProviderKeyLabel(account: string): string | null {
  if (!account.startsWith(providerAccountPrefix)) return null
  const provider = account.slice(providerAccountPrefix.length)
  return apiKeyProviders.find((entry) => entry.provider === provider)?.label ?? null
}

/**
 * iOS reinstall. Omit `removing` to list leftover provider-key accounts. Pass
 * `removing` (empty keeps them) to settle. Desktop has no such method.
 */
export async function reinstallProviderKeys(options?: { removing?: string[] }): Promise<{ prompt: boolean; accounts: string[] }> {
  const api = platformApi()
  if (!api?.reinstallProviderKeys) {
    if (options && 'removing' in options) throw new Error('Secure key storage is not available on this platform.')
    return { prompt: false, accounts: [] }
  }
  return api.reinstallProviderKeys(options)
}
