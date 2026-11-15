import { normalizeBaseUrl } from '../domain/baseUrl'
import { appleFoundationModelsChatProvider } from './appleFoundationModelsChatProvider'
import { chatProviderFor, registerChatProvider, type ChatProvider, type ChatRequest } from './chatProvider'
import { chatToolRoundLimitLine } from '../domain/chatToolResults'
import { defaultAnthropicModel } from '../config/appConfig'
import { isMobileBuild, shouldUseDesktopMlxBridge } from '../domain/mobileBuild'
import { assertCatalogModelFits } from '../domain/onDeviceModels'
import { hostSystemMemoryBytes } from '../platform/hostBridge'
import { providerRelayAvailable } from './providerRelayClient'
import type { ChatMessage, ModelConfig } from '../domain/types'
import type { ToolTurnRequest, ToolTurnResult } from './aiToolTurn'
import type { SandboxRunModelMessage, SandboxRunModelToolCall } from './sandboxAgentProtocol'
import type { ToolTurnMessage } from './aiToolTurn'
import { attachmentParts } from './attachmentParts'
import { aiResponse, errorMessage, type AiRequestOptions, type AiResponse, type AnthropicToolDefinition, maxToolCallsPerRound, tooManyToolCallsError } from './aiCore'
import { assertLocalOllamaModelFits, assertOllamaReachableHere, ensureSingleResidentOllamaModel, normalizeOllamaBaseUrl, ollamaChatProvider } from './ollamaChatProvider'
import { defaultAnthropicMaxTokens, fetchAnthropic, maxAnthropicToolIterations, anthropicChatProvider } from './anthropicChatProvider'
import { mlxChatProvider, withMlxServer } from './mlxChatProvider'
import { mobileMlxChatProvider } from './mobileMlxChatProvider'
import { azureOpenAiApiVersion, openAiCompatibleEndpointLabel, openAiChatProvider } from './openAiChatProvider'
import { fetchKeyedProvider, fetchServer, localModelAnswerTimeoutMs, parseResponse, providerEndpoint } from './modelRequestHttp'

/**
 * Direct desktop calls to a model provider. Anthropic, OpenAI, Azure and
 * OpenAI-compatible go through providerRelayClient to electron/providerRelay.ts,
 * which adds the API key. Ollama and the desktop MLX server are fetched here.
 * Coding agents and the sandbox agent stay in aiProviders.ts. Request URLs are
 * built with the URL API. No router and no tracer.
 */


/** iPhone and iPad run MLX on device. Desktop MLX uses the local server instead. */
export function shouldUseMobileMlxRuntime(): boolean {
  return isMobileBuild()
}

const workspaceContextBlock = /<poutine_workspace_context>[\s\S]*?<\/poutine_workspace_context>/u

function usesCatalogToolChannel(config: ModelConfig): boolean {
  if (config.provider === 'openai' || config.provider === 'azure' || config.provider === 'openaiCompatible' || config.provider === 'ollama') return true
  return config.provider === 'mlx' && shouldUseDesktopMlxBridge()
}

function toToolMessages(messages: ChatMessage[]): ToolTurnMessage[] {
  // The tool channel carries the images too (F4): a vision model on it sees the pixels.
  return messages.map((message) => {
    const { text, images } = attachmentParts(message)
    return { role: message.role, content: text, ...(images.length ? { images } : {}) }
  })
}

function stripWorkspaceContext(messages: SandboxRunModelMessage[]): { messages: SandboxRunModelMessage[]; removed: boolean } {
  let removed = false
  const next = messages.map((message) => {
    if (!message.content.includes('<poutine_workspace_context>')) return message
    removed = true
    return {
      ...message,
      content: message.content.replace(workspaceContextBlock, '').replace(/\n{3,}/gu, '\n\n').trim(),
    }
  })
  return { messages: next, removed }
}

function catalogAiResponse(
  content: string,
  inputTokens: number,
  outputTokens: number,
  started: number,
  modelName: string,
  finishReason: string | undefined,
): AiResponse {
  return aiResponse(content, inputTokens, outputTokens, Math.round(performance.now() - started), {
    contextWindow: {
      modelName,
      inputTokens,
      outputTokens,
      ...(finishReason ? { finishReason } : {}),
      reportedTruncation: false,
      reportedOverflow: false,
      contextExhausted: false,
      contextTooLarge: false,
    },
  })
}

async function executeCatalogCalls(tools: readonly AnthropicToolDefinition[], calls: readonly SandboxRunModelToolCall[], signal?: AbortSignal): Promise<SandboxRunModelMessage[]> {
  const results: SandboxRunModelMessage[] = []
  for (const [index, call] of calls.entries()) {
    const tool = tools.find((entry) => entry.name === call.name)
    let content: string
    if (index >= maxToolCallsPerRound) content = tooManyToolCallsError
    else if (!tool) content = `Unknown tool: ${call.name}`
    else {
      try {
        content = String(await tool.run(call.input, signal))
      } catch (error) {
        content = errorMessage(error)
      }
    }
    results.push({ role: 'tool', content, toolCallId: call.id, toolName: call.name })
  }
  return results
}

/** Runs the offered catalog for providers whose tool channel is not Anthropic's own loop. */
async function runCatalogToolLoop(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  requestOptions: AiRequestOptions,
): Promise<AiResponse> {
  const tools = requestOptions.anthropicTools ?? []
  const definitions = tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
  const started = performance.now()
  let turnMessages = toToolMessages(messages)
  let restoreMessages: SandboxRunModelMessage[] | null = null
  if (config.provider === 'ollama') {
    const stripped = stripWorkspaceContext(turnMessages)
    if (stripped.removed) {
      restoreMessages = turnMessages
      turnMessages = stripped.messages
    }
    assertLocalOllamaModelFits(config)
    await ensureSingleResidentOllamaModel(config.model, normalizeOllamaBaseUrl(config.baseUrl))
  }
  let inputTokens = 0
  let outputTokens = 0
  let text = ''
  let invoked = false
  for (let iteration = 0; iteration < maxAnthropicToolIterations; iteration += 1) {
    const result = await runModelToolTurn(config, { messages: turnMessages, tools: definitions }, signal, apiKey)
    inputTokens += result.usage.inputTokens
    outputTokens += result.usage.outputTokens
    if (result.text) text = result.text
    if (result.toolCalls.length === 0) {
      if (restoreMessages && !invoked) {
        const restored = await runModelToolTurn(config, { messages: restoreMessages, tools: [] }, signal, apiKey)
        inputTokens += restored.usage.inputTokens
        outputTokens += restored.usage.outputTokens
        return catalogAiResponse(restored.text, inputTokens, outputTokens, started, config.model, restored.stopReason)
      }
      return catalogAiResponse(text, inputTokens, outputTokens, started, config.model, invoked ? 'invoked_tools' : result.stopReason)
    }
    invoked = true
    const toolMessages = await executeCatalogCalls(tools, result.toolCalls, signal)
    const limited = iteration === maxAnthropicToolIterations - 1
    if (limited) {
      const last = toolMessages.at(-1)
      if (last) last.content = `${last.content}\n${chatToolRoundLimitLine}`
    }
    turnMessages = [
      ...turnMessages,
      { role: 'assistant', content: result.text, toolCalls: [...result.toolCalls] },
      ...toolMessages,
    ]
    if (limited) {
      const finalResult = await runModelToolTurn(config, { messages: turnMessages, tools: [] }, signal, apiKey)
      inputTokens += finalResult.usage.inputTokens
      outputTokens += finalResult.usage.outputTokens
      if (finalResult.text) text = finalResult.text
      return catalogAiResponse(text, inputTokens, outputTokens, started, config.model, 'tool_round_limit')
    }
  }
  return catalogAiResponse(text, inputTokens, outputTokens, started, config.model, invoked ? 'invoked_tools' : undefined)
}

export async function* modelRequestStream(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): AsyncGenerator<AiResponse, AiResponse, void> {
  assertOllamaReachableHere(config, isMobileBuild())
  if ((requestOptions.anthropicTools?.length ?? 0) > 0 && usesCatalogToolChannel(config)) {
    const response = await runCatalogToolLoop(config, messages, apiKey, signal, requestOptions)
    yield response
    return response
  }
  const request: ChatRequest = { config, messages, apiKey, signal, options: requestOptions }
  const provider = chatProviderFor(config.provider)
  // Desktop MLX streams from the bundled server; an MLX call elsewhere is one request.
  if (config.provider === 'mlx' && !shouldUseDesktopMlxBridge()) {
    const response = await provider.complete(request)
    yield response
    return response
  }
  return yield* provider.stream(request)
}

/**
 * ONE model turn with native tool calling for an agent loop that runs
 * elsewhere (the sandboxed Python sidecar): tool calls come back as data and
 * are never executed here; tool_use/tool_result pairing is preserved per
 * provider (src/services/aiToolTurn.ts). Keys stay in the main-process relay
 * like every other keyed call.
 */
export async function runModelToolTurn(
  config: ModelConfig,
  request: ToolTurnRequest,
  signal: AbortSignal | undefined,
  apiKey: string | undefined,
): Promise<ToolTurnResult> {
  const turn = await import('./aiToolTurn')
  const post = (body: unknown) => ({ method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (config.provider === 'anthropic') {
    const response = await fetchAnthropic(config, turn.anthropicToolTurnBody(config.model || defaultAnthropicModel, request, defaultAnthropicMaxTokens), apiKey, signal)
    return turn.parseAnthropicToolTurn(await parseResponse(response, 'Anthropic', { modelName: config.model }) as Parameters<typeof turn.parseAnthropicToolTurn>[0])
  }
  if (config.provider === 'ollama') {
    assertLocalOllamaModelFits(config)
    const baseUrl = normalizeOllamaBaseUrl(config.baseUrl)
    const response = await fetchServer(providerEndpoint(baseUrl, 'api/chat'), post(turn.ollamaToolTurnBody(config.model, request)), 'Ollama', baseUrl, { answerTimeoutMs: localModelAnswerTimeoutMs })
    return turn.parseOllamaToolTurn(await parseResponse(response, 'Ollama', { modelName: config.model }) as Parameters<typeof turn.parseOllamaToolTurn>[0])
  }
  if (config.provider === 'mlx') {
    assertCatalogModelFits(config.model, { platform: 'mac', totalBytes: hostSystemMemoryBytes() })
    return await withMlxServer(config.model, async (baseUrl) => {
      const response = await fetchServer(providerEndpoint(baseUrl, 'v1/chat/completions'), post({ ...turn.openAiToolTurnBody(config.model, request), stream: false }), 'mlx_lm.server', baseUrl, { answerTimeoutMs: localModelAnswerTimeoutMs })
      return turn.parseOpenAiToolTurn(await parseResponse(response, 'mlx_lm.server', { modelName: config.model }) as Parameters<typeof turn.parseOpenAiToolTurn>[0])
    })
  }
  if (config.provider === 'openai' || config.provider === 'openaiCompatible' || config.provider === 'azure') {
    const isAzure = config.provider === 'azure'
    const baseUrl = config.provider === 'openai' ? 'https://api.openai.com/v1' : config.baseUrl
    if (!baseUrl) throw new Error(isAzure ? 'Azure OpenAI base URL is required' : `${openAiCompatibleEndpointLabel} base URL is required`)
    const normalizedBaseUrl = normalizeBaseUrl(baseUrl)
    const relayed = providerRelayAvailable()
    const response = await fetchKeyedProvider(
      config.provider,
      providerEndpoint(normalizedBaseUrl, 'chat/completions', isAzure ? { 'api-version': azureOpenAiApiVersion } : undefined),
      {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          ...(!relayed && apiKey ? (isAzure ? { 'api-key': apiKey } : { authorization: `Bearer ${apiKey}` }) : {}),
        },
        body: JSON.stringify(turn.openAiToolTurnBody(config.model, request)),
      },
      config.provider === 'openai' ? 'OpenAI API' : isAzure ? 'Azure OpenAI' : openAiCompatibleEndpointLabel,
      normalizedBaseUrl,
    )
    return turn.parseOpenAiToolTurn(await parseResponse(response) as Parameters<typeof turn.parseOpenAiToolTurn>[0])
  }
  throw new Error(`The ${config.provider} provider cannot serve agent model calls. Choose an Anthropic, OpenAI, ${openAiCompatibleEndpointLabel}, Azure, Ollama or MLX model.`)
}

export async function modelRequest(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): Promise<AiResponse> {
  assertOllamaReachableHere(config, isMobileBuild())

  if ((requestOptions.anthropicTools?.length ?? 0) > 0 && usesCatalogToolChannel(config)) {
    return runCatalogToolLoop(config, messages, apiKey, signal, requestOptions)
  }

  return chatProviderFor(config.provider).complete({ config, messages, apiKey, signal, options: requestOptions })
}

/** MLX is the bundled server on desktop and the Capacitor plugin on iPhone and iPad. */
const mlxProvider: ChatProvider = {
  kinds: ['mlx'],
  local: true,
  stream: (request) => (shouldUseMobileMlxRuntime() ? mobileMlxChatProvider : mlxChatProvider).stream(request),
  complete: (request) => (shouldUseMobileMlxRuntime() ? mobileMlxChatProvider : mlxChatProvider).complete(request),
}

for (const provider of [openAiChatProvider, ollamaChatProvider, anthropicChatProvider, mlxProvider, appleFoundationModelsChatProvider]) registerChatProvider(provider)
