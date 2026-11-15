import { memoizedImport } from '../domain/memoizedImport'
import type { ChatMessage, ModelConfig } from '../domain/types'
import type { AiRequestOptions, AiResponse, OllamaModelInventory } from './aiCore'
import type { ToolTurnRequest, ToolTurnResult } from './aiToolTurn'

/**
 * The model client. Types, errors, model keys, base URLs, option presets and the
 * mobile MLX helpers are in aiCore.ts (always loaded). The provider implementations
 * (Ollama, Anthropic, OpenAI-compatible endpoints, the key relay, Claude CLI
 * and the sandbox agent) are in aiProviders.ts and load on the first model call, so
 * they stay out of the startup chunk (tests/perf/bundleBudget.perf.test.ts). Import
 * from here: these wrappers keep the same signatures.
 */
export * from './aiCore'

const providerLoad: { current: Promise<typeof import('./aiProviders')> | null } = { current: null }
function loadProviders() {
  return memoizedImport(providerLoad, () => import('./aiProviders'))
}
const ollamaLoad: { current: Promise<typeof import('./ollamaChatProvider')> | null } = { current: null }
function loadOllama() {
  return memoizedImport(ollamaLoad, () => import('./ollamaChatProvider'))
}
const toolTurnLoad: { current: Promise<typeof import('./modelRequest')> | null } = { current: null }
function loadToolTurn() {
  return memoizedImport(toolTurnLoad, () => import('./modelRequest'))
}

export async function runModel(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): Promise<AiResponse> {
  return (await loadProviders()).runModel(config, messages, apiKey, signal, requestOptions)
}

export async function* streamModel(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): AsyncGenerator<AiResponse, AiResponse, void> {
  return yield* (await loadProviders()).streamModel(config, messages, apiKey, signal, requestOptions)
}

export async function runModelToolTurn(
  config: ModelConfig,
  request: ToolTurnRequest,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<ToolTurnResult> {
  return (await loadToolTurn()).runModelToolTurn(config, request, signal, apiKey)
}

export async function listOllamaModels(baseUrl?: string, signal?: AbortSignal): Promise<OllamaModelInventory> {
  return (await loadOllama()).listOllamaModels(baseUrl, signal)
}

export async function ollamaEmbeddingModelNames(names: readonly string[], baseUrl?: string, signal?: AbortSignal): Promise<string[]> {
  return (await loadOllama()).ollamaEmbeddingModelNames(names, baseUrl, signal)
}

export async function ollamaModelTakesImages(name: string, baseUrl?: string, signal?: AbortSignal): Promise<boolean | null> {
  return (await loadOllama()).ollamaModelTakesImages(name, baseUrl, signal)
}

export async function embedOllamaTexts(model: string, texts: readonly string[], baseUrl?: string, signal?: AbortSignal): Promise<number[][]> {
  return (await loadOllama()).embedOllamaTexts(model, texts, baseUrl, signal)
}

export async function warmOllamaModel(config: ModelConfig, options: { timeoutMs?: number } = {}): Promise<void> {
  return (await loadOllama()).warmOllamaModel(config, options)
}

export async function unloadOllamaModel(config: ModelConfig, options: { timeoutMs?: number } = {}): Promise<void> {
  return (await loadOllama()).unloadOllamaModel(config, options)
}
