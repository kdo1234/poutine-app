import { normalizeBaseUrl } from '../domain/baseUrl'
import type { ChatProvider } from './chatProvider'
import { assertCatalogModelFits } from '../domain/onDeviceModels'
import { desktopMlxBridge, hostSystemMemoryBytes } from '../platform/hostBridge'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { aiResponse, estimateTokens, flatPromptMessage, type AiResponse } from './aiCore'
import { openAiMessages, streamOpenAiCompatible } from './openAiChatProvider'
import { fetchServer, parseResponse, providerEndpoint } from './modelRequestHttp'

// macOS MLX runtime: ask the Electron main process to start (or reuse) the
// owner-installed mlx_lm.server child process for this model and return its base URL, held
// for this request: main does not stop that server for another model until `release`.
async function leaseMlxServer(model: string): Promise<{ baseUrl: string; release: () => void }> {
  const bridge = desktopMlxBridge() ?? undefined
  if (!bridge) {
    throw new Error('MLX runtime is not available in this build. Run the desktop app.')
  }
  const result = await bridge.ensureServer(model)
  return { baseUrl: normalizeBaseUrl(result.baseUrl), release: () => void bridge.releaseServer?.(result.leaseId) }
}

/** Runs one non-streaming MLX request while holding its model's server. */
export async function withMlxServer<T>(model: string, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = await leaseMlxServer(model)
  try {
    return await run(server.baseUrl)
  } finally {
    server.release()
  }
}

async function* streamMlxServer(config: ModelConfig, messages: ChatMessage[], signal: AbortSignal | undefined): AsyncGenerator<AiResponse, AiResponse, void> {
  assertCatalogModelFits(config.model, { platform: 'mac', totalBytes: hostSystemMemoryBytes() })
  // macOS: route to the bundled mlx_lm.server (spawned by the Electron main
  // process). It speaks /v1/chat/completions with SSE streaming, so this is
  // a real streaming response.
  const server = await leaseMlxServer(config.model)
  try {
    return yield* streamOpenAiCompatible(server.baseUrl, config.model, messages, signal, 'mlx_lm.server')
  } finally {
    server.release()
  }
}

/** One non-streaming call to the bundled desktop MLX server. Eval and batch callers use it. */
async function requestMlxServer(config: ModelConfig, messages: ChatMessage[], signal: AbortSignal | undefined): Promise<AiResponse> {
  const started = performance.now()
  const prompt = messages.map(flatPromptMessage).join('\n')
  assertCatalogModelFits(config.model, { platform: 'mac', totalBytes: hostSystemMemoryBytes() })
  // macOS: ensure the bundled mlx_lm.server child process is running and
  // route the request through its OpenAI-compatible non-streaming endpoint.
  // Eval and batch callers go through this path. Chat streams through
  // modelRequestStream's MLX branch above.
  const cleanMessages = openAiMessages(messages)
  const json = await withMlxServer(config.model, async (baseUrl) => {
    const response = await fetchServer(providerEndpoint(baseUrl, 'v1/chat/completions'), {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: config.model, messages: cleanMessages, stream: false }),
    }, 'mlx_lm.server', baseUrl)
    return (await parseResponse(response, 'mlx_lm.server', { modelName: config.model })) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
  })
  const content = json.choices?.[0]?.message?.content ?? ''
  return aiResponse(
    content,
    json.usage?.prompt_tokens ?? estimateTokens(prompt),
    json.usage?.completion_tokens ?? estimateTokens(content),
    Math.round(performance.now() - started),
  )
}

/** Desktop MLX through the bundled mlx_lm.server. */
export const mlxChatProvider: ChatProvider = {
  kinds: ['mlx'],
  local: true,
  stream: ({ config, messages, signal }) => streamMlxServer(config, messages, signal),
  complete: ({ config, messages, signal }) => requestMlxServer(config, messages, signal),
}
