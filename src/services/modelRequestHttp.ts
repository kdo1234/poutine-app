import { isAbortError } from '../domain/errors'
import { isModelNotFoundBody, providerErrorCause } from '../domain/errorText/model'
import { ProviderRelayError, localModelRelayAvailable, providerRelayAvailable, relayedLocalModelFetch, relayedProviderFetch, type RelayedProvider } from './providerRelayClient'
import { fetchWithRetry } from '../domain/httpRetry'
import { fetchWithHeaderTimeout, fetchWithTimeout } from '../domain/fetchTimeout'
import { reportRequestAnswered, reportRequestFailed } from '../domain/networkReachability'
import { iosPlainHttpProblem } from '../domain/baseUrl'
import { pairedOllamaDeviceId } from '../domain/pairedOllama'
import { pairedOllamaFetch } from './pairedOllamaRelay'
import { AiContextWindowError, AiProviderError, ModelNotFoundError, ModelNotInstalledError, ServerConnectionError, type AiContextWindowMetadata } from './aiCore'

/** Base URL plus a relative path, via the URL API. A query is search params. */
export function providerEndpoint(baseUrl: string, path: string, query?: Record<string, string>): string {
  const relative = path.replace(/^\/+/, '')
  const withSlash = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const url = new URL(relative, withSlash)
  if (query) {
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  }
  return url.toString()
}

function isContextWindowErrorMessage(message: string) {
  return /\b(context|prompt)\b.*\b(length|window|too large|exceed|overflow|maximum|max)\b/i.test(message)
    || /\bmaximum context length\b/i.test(message)
    || /\bcontext_length_exceeded\b/i.test(message)
}

/**
 * The error for a provider's non-OK response (J2, AI2): its body goes through the one mapper
 * (providerErrorCause), never onto the screen as raw JSON. A context-window refusal keeps its
 * structured metadata; Ollama's "model not found" is a typed ModelNotInstalledError, and a remote
 * provider's `model_not_found` a typed ModelNotFoundError that offers "Choose Model…" (R14).
 */
export async function providerResponseError(response: Response, provider: string, contextWindow: AiContextWindowMetadata = {}): Promise<Error> {
  const body = await response.text()
  const cause = providerErrorCause(body, response.status, response.statusText)
  if (isContextWindowErrorMessage(cause) || isContextWindowErrorMessage(body)) return new AiContextWindowError(cause, contextWindow)
  const missingModel = provider === 'Ollama' && response.status === 404 && /\bmodel\b.*\bnot found\b/iu.test(cause)
  if (missingModel && contextWindow.modelName) return new ModelNotInstalledError(contextWindow.modelName, { provider, status: response.status })
  if (provider !== 'Ollama' && contextWindow.modelName && isModelNotFoundBody(body)) return new ModelNotFoundError(contextWindow.modelName, { provider, status: response.status })
  return new AiProviderError('request-failed', cause, { provider, status: response.status })
}

export async function parseResponse(response: Response, provider = 'The model provider', contextWindow: AiContextWindowMetadata = {}): Promise<unknown> {
  if (!response.ok) throw await providerResponseError(response, provider, contextWindow)
  const text = await response.text()
  return text ? JSON.parse(text) : {}
}



/**
 * A call to a model server on this device (Ollama, the bundled MLX server) or a paired Mac's Ollama. On
 * desktop main sends it (electron/localModelRelay.ts); the renderer policy has no loopback connect source.
 */
/**
 * How long a local model (Ollama, mlx_lm.server) may take before it answers: loading the model, evaluating the
 * prompt and, for a thinking model, its thinking (gemma4 thinks ~30 s before its first word). A non-streamed reply
 * answers only when it is finished, so this covers it whole. The default 30-second limit cut these off, and the
 * abort left an empty reply marked cancelled.
 */
export const localModelAnswerTimeoutMs = 300_000

/** A model reply's time limits: `answerTimeoutMs` covers only the wait for the server's answer (a streamed or long
 *  reply then runs until it ends or the caller stops it). Without it, the whole request has the default limit. */
export type FetchServerOptions = { answerTimeoutMs?: number }

export async function fetchServer(input: RequestInfo | URL, init: RequestInit | undefined, server: string, url: string, options: FetchServerOptions = {}) {
  const plainHttp = iosPlainHttpProblem(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (plainHttp) throw new ServerConnectionError(server, url, new Error(plainHttp))
  try {
    // A paired Mac's Ollama is reached only through the encrypted LAN relay (decision 8).
    if (typeof input === 'string' && pairedOllamaDeviceId(input)) return await pairedOllamaFetch(input, init)
    const relayServer = server === 'Ollama' ? 'ollama' : 'mlx'
    const send = localModelRelayAvailable() && typeof input === 'string'
      ? (target: RequestInfo | URL, options?: RequestInit) => relayedLocalModelFetch(relayServer, input, options)
      : fetch
    const response = options.answerTimeoutMs
      ? await fetchWithHeaderTimeout(send, input, init ?? {}, options.answerTimeoutMs)
      : await fetchWithTimeout(send, input, init ?? {})
    reportRequestAnswered(url)
    return response
  } catch (error) {
    if (isAbortError(error)) throw error
    reportRequestFailed(url, error)
    throw new ServerConnectionError(server, url, error)
  }
}

/**
 * Keyed provider calls. On desktop the Electron main process sends them
 * (providerRelayClient → electron/providerRelay.ts) and adds the stored API
 * key, so keys never enter the renderer. Elsewhere an explicitly passed key
 * is used with a plain fetch (no key storage exists off desktop).
 */
async function fetchKeyedProviderOnce(provider: RelayedProvider, url: string, init: RequestInit, server: string, baseUrl: string) {
  if (!providerRelayAvailable()) return fetchServer(url, init, server, baseUrl)
  try {
    return await relayedProviderFetch(provider, url, init)
  } catch (error) {
    if (isAbortError(error) || error instanceof ProviderRelayError) throw error
    throw new ServerConnectionError(server, baseUrl, error)
  }
}

/** Keyed provider call with retries/backoff on connection failures, 429 and 5xx (httpRetry). */
export function fetchKeyedProvider(provider: RelayedProvider, url: string, init: RequestInit, server: string, baseUrl: string) {
  return fetchWithRetry(() => fetchKeyedProviderOnce(provider, url, init, server, baseUrl), {
    signal: init.signal ?? undefined,
    url: baseUrl,
    isRetryableError: (error) => error instanceof ServerConnectionError,
  })
}

export function modelName(value: { name?: unknown; model?: unknown }) {
  const model = typeof value.model === 'string' && value.model.trim() ? value.model.trim() : ''
  const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : ''
  return model || name
}
