/**
 * Main-process relay for model-provider HTTP calls that carry an API key
 * (Anthropic, OpenAI, Azure OpenAI, OpenAI-compatible endpoint — stored id `openaiCompatible`).
 *
 * The renderer builds the request (URL, JSON body, non-secret headers) and
 * asks main to send it; main validates the URL against the provider's own
 * endpoints or an origin approved for that key, reads the key from the secret store, adds the auth header, and
 * streams the response back as `ai:providerEvent` chunks. Provider keys never
 * enter the renderer, and a compromised renderer cannot point a keyed request
 * at another host.
 */
import { credentialTransportAllowed } from '../src/domain/loopbackUrl'
import type { AgentAbortResult, ProviderRelayEvent, ProviderRelayHead, ProviderRelayRequest } from '../src/platform/agentPlatformTypes'
import { errorMessage } from '../src/domain/errors'
import { missingProviderKeyMessage, providerKeyTestResultForStatus, providerKeyTestUrl, type ProviderKeyTestResult } from '../src/domain/providerApiKeys'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { sendIpcEvent } from './ipcEvents'
import { createRelayStreams } from './relayStreams'

/** The provider union is owned by `ProviderRelayRequest` in src/platform/agentPlatformTypes.ts. */
export type KeyedProvider = ProviderRelayRequest['provider']
export const keyedProviders = ['anthropic', 'openai', 'azure', 'openaiCompatible'] as const satisfies readonly KeyedProvider[]
// Every provider in the IPC type must be listed above.
const keyedProvidersCoverIpcType: Exclude<KeyedProvider, (typeof keyedProviders)[number]> extends never ? true : false = true
void keyedProvidersCoverIpcType

export function isKeyedProvider(value: unknown): value is KeyedProvider {
  return typeof value === 'string' && (keyedProviders as readonly string[]).includes(value)
}

export type { ProviderRelayEvent, ProviderRelayHead, ProviderRelayRequest }

export type ProviderRelayTarget = { senderId: number; send: (event: ProviderRelayEvent) => void }

type FetchLike = (url: string, init: RequestInit) => Promise<Response>


function originOf(raw: string): string | null {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  } catch {
    // best-effort: a provider URL that does not parse has no origin
    return null
  }
}

/**
 * Origins of the base URLs the user configured for `provider` in app settings
 * (e.g. `selectedModel: { provider: 'openaiCompatible', baseUrl }`), found by a
 * depth-limited walk over settings values shaped like a model config.
 */
export function configuredProviderBaseUrls(settings: unknown, provider: string): string[] {
  const urls = new Set<string>()
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    const record = value as Record<string, unknown>
    if (record.provider === provider && typeof record.baseUrl === 'string' && originOf(record.baseUrl.trim())) urls.add(record.baseUrl.trim())
    for (const child of Object.values(record)) visit(child, depth + 1)
  }
  visit(settings, 0)
  return [...urls]
}

export function configuredProviderOrigins(settings: unknown, provider: KeyedProvider): string[] {
  return [...new Set(configuredProviderBaseUrls(settings, provider).flatMap((url) => originOf(url) ?? []))]
}

/**
 * Keyed requests may go to the provider's own API, or to an origin the caller
 * names when the transport is allowed (https, or http on loopback or a private
 * LAN). Loopback is not enough on its own. `start` asks `approveOrigin`
 * (secret destinations: a bound origin or that service's default port is
 * silent; any other port asks) before a key is sent.
 */
export function providerRequestUrlAllowed(provider: KeyedProvider, rawUrl: string, configuredOrigins: readonly string[] = []): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    // best-effort: a request URL that does not parse is refused
    return false
  }
  if (url.username || url.password) return false
  if (!isKeyedProvider(provider)) return false
  if (configuredOrigins.includes(url.origin) && credentialTransportAllowed(url)) return true
  switch (provider) {
    case 'anthropic':
      return url.protocol === 'https:' && url.host === 'api.anthropic.com'
    case 'openai':
      return url.protocol === 'https:' && url.host === 'api.openai.com'
    case 'azure':
      return url.protocol === 'https:' && (url.hostname.endsWith('.openai.azure.com') || url.hostname.endsWith('.cognitiveservices.azure.com'))
    default:
      return false
  }
}

// Only non-secret, provider-protocol headers pass through from the renderer.
const forwardedHeaderNames = new Set(['content-type', 'accept', 'anthropic-version', 'anthropic-beta'])

function forwardedHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase()
    if (forwardedHeaderNames.has(lower) && typeof value === 'string') result[lower] = value
  }
  return result
}

function authHeaders(provider: KeyedProvider, key: string | null): Record<string, string> {
  if (!key) return {}
  if (provider === 'anthropic') return { 'x-api-key': key }
  if (provider === 'azure') return { 'api-key': key }
  return { authorization: `Bearer ${key}` }
}


function validRequest(value: unknown): value is ProviderRelayRequest {
  const request = value as Partial<ProviderRelayRequest> | null
  return Boolean(request)
    && typeof request?.requestId === 'string' && request.requestId.length > 0 && request.requestId.length <= 128
    && isKeyedProvider(request.provider)
    && typeof request.url === 'string'
    && (request.method === 'POST' || request.method === 'GET')
    && (request.body === undefined || typeof request.body === 'string')
}

export function createProviderRelay(deps: {
  getKey: (provider: KeyedProvider) => Promise<string | null>
  /**
   * May a request for `provider` go to `origin` — a base URL outside the
   * provider's own API and loopback? Main answers from the key's bound
   * destinations (electron/secretDestinations.ts), never from settings alone.
   */
  approveOrigin?: (provider: KeyedProvider, origin: string) => Promise<boolean>
  /** Main's HTTP client: Chromium's stack in the app (electron/fetchOnlySession.ts), so a corporate proxy and CA apply. */
  fetch: FetchLike
  /** The base URLs the user configured for `provider` in app settings (Azure and an OpenAI-compatible endpoint have no built-in one). */
  configuredBaseUrls?: (provider: KeyedProvider) => Promise<string[]>
}) {
  const fetchImpl = deps.fetch
  const streams = createRelayStreams()

  return {
    async start(target: ProviderRelayTarget, request: unknown): Promise<ProviderRelayHead> {
      if (!validRequest(request)) return { ok: false, code: 'invalid', error: 'Invalid model provider request.' }
      let allowed = providerRequestUrlAllowed(request.provider, request.url)
      const origin = originOf(request.url)
      if (!allowed && origin && deps.approveOrigin && providerRequestUrlAllowed(request.provider, request.url, [origin])) {
        // best-effort: an origin approval that fails does not allow the origin
        allowed = await deps.approveOrigin(request.provider, origin).catch(() => false)
      }
      if (!allowed) {
        return { ok: false, code: 'blocked', error: `Requests with the ${request.provider} API key may only go to that provider's API.` }
      }
      let key: string | null
      try {
        key = await deps.getKey(request.provider)
      } catch (error) {
        return { ok: false, code: 'key-unavailable', error: errorMessage(error) }
      }
      if (!key) {
        const error = missingProviderKeyMessage(request.provider)
        if (error) return { ok: false, code: 'missing-key', error }
      }
      const controller = streams.begin(target.senderId, request.requestId)
      let response: Response
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: { ...forwardedHeaders(request.headers), ...authHeaders(request.provider, key) },
          ...(request.body !== undefined ? { body: request.body } : {}),
          // Never follow a redirect with the key (SEC-4): fetch strips only
          // Authorization on a cross-origin hop, not x-api-key or api-key.
          redirect: 'manual',
          signal: controller.signal,
        })
      } catch (error) {
        streams.drop(target.senderId, request.requestId)
        return { ok: false, code: 'connection', error: errorMessage(error) }
      }
      if (response.status >= 300 && response.status < 400) {
        streams.drop(target.senderId, request.requestId)
        controller.abort()
        return { ok: false, code: 'connection', error: `The model provider answered with a redirect (HTTP ${response.status}); keyed requests do not follow redirects. Check the provider base URL.` }
      }
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => { headers[name] = value })
      void streams.pump(target, request.requestId, response, controller)
      return { ok: true, status: response.status, statusText: response.statusText, headers }
    },

    /**
     * "Test key": one GET (list models) with the stored key, sent from main. The key never leaves main; the answer is
     * the typed result only. Follows the same destination rules as `start` and never follows a redirect.
     */
    async testKey(provider: unknown): Promise<ProviderKeyTestResult> {
      if (!isKeyedProvider(provider)) return { kind: 'unreachable', reason: 'Unknown API key provider.' }
      // best-effort: a base-URL list that fails is no configured URL
      const configured = (await deps.configuredBaseUrls?.(provider).catch(() => [])) ?? []
      const url = providerKeyTestUrl(provider, configured[0] ?? null)
      if (!url) return { kind: 'unreachable', reason: 'Set the endpoint for this provider in the model settings first.' }
      let allowed = providerRequestUrlAllowed(provider, url)
      const origin = originOf(url)
      if (!allowed && origin && deps.approveOrigin && providerRequestUrlAllowed(provider, url, [origin])) {
        // best-effort: an origin approval that fails does not allow the origin
        allowed = await deps.approveOrigin(provider, origin).catch(() => false)
      }
      if (!allowed) return { kind: 'unreachable', reason: `Requests with the ${provider} API key may only go to that provider's API.` }
      let key: string | null
      try {
        key = await deps.getKey(provider)
      } catch (error) {
        return { kind: 'unreachable', reason: errorMessage(error) }
      }
      if (!key) return { kind: 'unreachable', reason: 'No API key is saved for this provider.' }
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers: { ...(provider === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}), ...authHeaders(provider, key) },
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        // best-effort: cancelling a response body is cleanup
        void response.body?.cancel().catch(() => undefined)
        return providerKeyTestResultForStatus(response.status)
      } catch (error) {
        return { kind: 'unreachable', reason: errorMessage(error) }
      }
    },

    abort: streams.abort,
  }
}

export type ProviderRelay = ReturnType<typeof createProviderRelay>

type RelaySender = { id: number; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void }
type IpcLike = Pick<IpcRegistrar<{ sender: RelaySender }>, 'handle'>

export function registerProviderRelayIpc(ipc: IpcLike, relay: ProviderRelay) {
  ipc.handle('ai:providerRequestStart', (event, request) => {
    const sender = event.sender
    return relay.start({
      senderId: sender.id,
      send: (relayEvent) => { if (!sender.isDestroyed()) sendIpcEvent(sender, 'ai:providerEvent', relayEvent) },
    }, request)
  })
  ipc.handle('ai:providerKeyTest', (_event, provider) => relay.testKey(provider))
  ipc.handle('ai:providerRequestAbort', (event, requestId): AgentAbortResult =>
    typeof requestId === 'string' && relay.abort(event.sender.id, requestId) ? { ok: true } : { ok: false, reason: 'not-running' })
}
