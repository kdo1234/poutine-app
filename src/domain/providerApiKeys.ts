import { normalizeBaseUrl } from './baseUrl'
import { providerDisplayName } from './harnessRegistry'
import type { ProviderKind } from './types'

/**
 * ONE rule for "this provider can't run without its API key": the main-process relay refuses
 * the request with it (electron/providerRelay.ts), and a routine's Model line shows it inline
 * before a run fails (RD-3, src/app/routinePanelModel.ts). An OpenAI-compatible endpoint
 * (`openaiCompatible`) may run with no key; the hosted providers may not.
 */
const requiredKeyProviders = new Set<ProviderKind>(['anthropic', 'openai', 'azure'])

/** The refusal for a provider whose required key is not saved, or null when it may run without one. */
export function missingProviderKeyMessage(provider: ProviderKind): string | null {
  if (!requiredKeyProviders.has(provider)) return null
  return `${providerDisplayName(provider)} API key is not set. Add it in Settings under API Keys.`
}

/** What "Test key" found: the key works, the provider refused it, or the provider could not be reached. */
export type ProviderKeyTestResult =
  | { kind: 'ok' }
  | { kind: 'badKey'; status: number }
  | { kind: 'unreachable'; reason: string }

/** The one minimal request that proves a key: list the models. The key itself is added by the native transport. */
export function providerKeyTestRequest(provider: ProviderKind): { path: string; anthropicVersion?: string } {
  if (provider === 'anthropic') return { path: '/v1/models?limit=1', anthropicVersion: '2023-06-01' }
  if (provider === 'azure') return { path: '/openai/models?api-version=2024-10-21' }
  return { path: '/v1/models' }
}

/**
 * The full URL of the test request on the Mac. Anthropic and OpenAI go to their own API; Azure and an OpenAI-compatible
 * endpoint go to the base URL the user configured (null when none is, so there is nothing to test).
 */
export function providerKeyTestUrl(provider: ProviderKind, configuredBaseUrl: string | null): string | null {
  const { path } = providerKeyTestRequest(provider)
  if (provider === 'anthropic') return `https://api.anthropic.com${path}`
  if (provider === 'openai') return `https://api.openai.com${path}`
  const base = configuredBaseUrl ? normalizeBaseUrl(configuredBaseUrl) : ''
  if (!base) return null
  if (provider === 'azure') return URL.canParse(base) ? `${new URL(base).origin}${path}` : null
  return base.endsWith('/v1') ? `${base}/models` : `${base}${path}`
}

/** The result for an HTTP answer: 2xx is ok, 401 and 403 are a bad key, any other status is unreachable with that status. */
export function providerKeyTestResultForStatus(status: number): ProviderKeyTestResult {
  if (status >= 200 && status < 300) return { kind: 'ok' }
  if (status === 401 || status === 403) return { kind: 'badKey', status }
  return { kind: 'unreachable', reason: `The provider answered with status ${status}.` }
}

/** The line Settings shows under a key after "Test key". */
export function providerKeyTestMessage(result: ProviderKeyTestResult): string {
  if (result.kind === 'ok') return 'Key works.'
  if (result.kind === 'badKey') return `The provider refused this key (status ${result.status}). Enter it again.`
  return `Unable to reach the provider: ${result.reason}`
}
