/**
 * Main-process relay for keyless model-server HTTP: Ollama and the bundled mlx_lm.server. The renderer's
 * Content-Security-Policy names no loopback connect source, so list, show, chat streaming, embed, warm,
 * unload and delete all reach the server through here (src/services/localModelRelayClient.ts).
 *
 * Main decides where a request may go, never the renderer: an Ollama request must name the Ollama base URL
 * in app settings when that is on this Mac, or a private-network origin the user approved (SEC-1,
 * `grantedConnectOrigins`); an MLX request must name a server main has leased. The path must be one of the
 * server's own API paths with its method; only content-type and accept pass; a redirect is never followed.
 * The answer streams back as `ai:localModelEvent` chunks (relayStreams.ts).
 */
import type { LocalModelRequest, ProviderRelayHead } from '../src/platform/agentPlatformTypes'
import { grantedConnectOrigins } from '../src/domain/contentSecurityPolicy'
import { urlHost } from '../src/domain/loopbackUrl'
import { errorMessage } from '../src/domain/errors'
import { readSetting } from '../src/domain/settings/readSetting'
import type { AgentAbortResult } from '../src/platform/agentPlatformTypes'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { sendIpcEvent } from './ipcEvents'
import { configuredProviderBaseUrls } from './providerRelay'
import { createRelayStreams, type RelayTarget } from './relayStreams'

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** The API paths a renderer may call, each with its method. */
const allowedPaths: Record<LocalModelRequest['server'], Record<string, LocalModelRequest['method']>> = {
  ollama: {
    '/api/tags': 'GET',
    '/api/ps': 'GET',
    '/api/show': 'POST',
    '/api/chat': 'POST',
    '/api/generate': 'POST',
    '/api/embed': 'POST',
    '/api/delete': 'DELETE',
  },
  mlx: {
    '/v1/chat/completions': 'POST',
    '/v1/models': 'GET',
  },
}

const forwardedHeaderNames = new Set(['content-type', 'accept'])

function originOf(raw: string): string | null {
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.origin : null
}

/** The origins an Ollama request may name: the configured base URL when on this Mac, and the user's approved LAN origins. */
export function ollamaAllowedOrigins(settings: unknown): string[] {
  const configured = [readSetting(settings, 'ollamaBaseUrl'), ...configuredProviderBaseUrls(settings, 'ollama')]
  const local = configured.flatMap((url) => (typeof url === 'string' && urlHost(url).loopback ? originOf(url) ?? [] : []))
  return [...new Set([...local, ...grantedConnectOrigins(settings)])]
}

export function localModelRequestRefusal(request: LocalModelRequest, allowedOrigins: readonly string[]): string | null {
  if (!URL.canParse(request.url)) return 'The model server URL is not a URL.'
  const url = new URL(request.url)
  const origin = originOf(request.url)
  if (!origin || !allowedOrigins.includes(origin)) return 'Poutine only talks to the model server set in Settings.'
  if (url.search || url.hash) return 'The model server path takes no query.'
  if (allowedPaths[request.server][url.pathname] !== request.method) return `The model server call ${request.method} ${url.pathname} is not allowed.`
  return null
}

function forwardedHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (forwardedHeaderNames.has(name.toLowerCase()) && typeof value === 'string') result[name.toLowerCase()] = value
  }
  return result
}

export function createLocalModelRelay(deps: {
  fetch: FetchLike
  /** App settings (the Ollama base URL and the approved private-network origins). */
  settings: () => Promise<unknown>
  /** Base URLs of the MLX servers main has leased. */
  mlxBaseUrls: () => Promise<string[]>
}) {
  const streams = createRelayStreams()

  return {
    async start(target: RelayTarget, request: LocalModelRequest): Promise<ProviderRelayHead> {
      if (!request.requestId || request.requestId.length > 128) return { ok: false, code: 'invalid', error: 'Invalid model server request.' }
      let allowedOrigins: string[]
      try {
        allowedOrigins = request.server === 'ollama'
          ? ollamaAllowedOrigins(await deps.settings())
          : (await deps.mlxBaseUrls()).flatMap((url) => originOf(url) ?? [])
      } catch (error) {
        return { ok: false, code: 'invalid', error: errorMessage(error) }
      }
      const refusal = localModelRequestRefusal(request, allowedOrigins)
      if (refusal) return { ok: false, code: 'blocked', error: refusal }
      const controller = streams.begin(target.senderId, request.requestId)
      let response: Response
      try {
        response = await deps.fetch(request.url, {
          method: request.method,
          headers: forwardedHeaders(request.headers),
          ...(request.body !== undefined && request.method !== 'GET' ? { body: request.body } : {}),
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
        return { ok: false, code: 'connection', error: `The model server answered with a redirect (HTTP ${response.status}); redirects are not followed. Check the base URL.` }
      }
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => { headers[name] = value })
      void streams.pump(target, request.requestId, response, controller)
      return { ok: true, status: response.status, statusText: response.statusText, headers }
    },
    abort: streams.abort,
  }
}

export type LocalModelRelay = ReturnType<typeof createLocalModelRelay>

type RelaySender = { id: number; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void }
type IpcLike = Pick<IpcRegistrar<{ sender: RelaySender }>, 'handle'>

export function registerLocalModelRelayIpc(ipc: IpcLike, relay: LocalModelRelay) {
  ipc.handle('ai:localModelRequestStart', (event, request) => {
    const sender = event.sender
    return relay.start({
      senderId: sender.id,
      send: (relayEvent) => { if (!sender.isDestroyed()) sendIpcEvent(sender, 'ai:localModelEvent', relayEvent) },
    }, request)
  })
  ipc.handle('ai:localModelRequestAbort', (event, requestId): AgentAbortResult =>
    relay.abort(event.sender.id, requestId) ? { ok: true } : { ok: false, reason: 'not-running' })
}
