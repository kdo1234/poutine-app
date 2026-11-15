import type { ChatProvider, ChatRequest, ChatStreamEvent } from './chatProvider'
import { recordRuntimeBreadcrumb } from './runtimeDiagnostics'
import { stripModelThinking } from './modelThinkingOutput'
import {
  aiResponse,
  assertMobileMlxMemoryAvailable,
  errorMessage,
  estimateTokens,
  flatPromptMessage,
  mobileMlxGenerationOptions,
  mobileMlxPrompt,
  mobileMlxPromptCharacters,
  snapshotMobileMemory,
} from './aiCore'

/** iPhone and iPad run MLX on device through the Capacitor plugin; desktop MLX uses the bundled server (mlxChatProvider). */
async function runMobileMlx({ config, messages, options: requestOptions = {} }: ChatRequest): Promise<ChatStreamEvent> {
  const prompt = messages.map(flatPromptMessage).join('\n')
  const generationOptions = mobileMlxGenerationOptions(messages, requestOptions)
  const boundedPrompt = mobileMlxPrompt(messages, generationOptions)
  const promptCharacters = mobileMlxPromptCharacters(boundedPrompt)
  // iOS: on-device inference via the Capacitor MLX plugin.
  // Dynamic import keeps Capacitor out of Electron / test builds.
  recordRuntimeBreadcrumb({
    category: 'model',
    event: 'mobile_mlx_import_start',
    details: {
      model: config.model,
      promptCharacters,
      originalPromptCharacters: prompt.length,
      maxNewTokens: generationOptions.maxNewTokens,
      contextTokenLimit: generationOptions.contextTokenLimit,
    },
  })
  const { PoutineDiagnostics, PoutineMLX } = await import('../platform/capacitorPlatformApi')
  await assertMobileMlxMemoryAvailable(PoutineDiagnostics, 'mobile_mlx_preflight', config.model)
  recordRuntimeBreadcrumb({
    category: 'model',
    event: 'mobile_mlx_import_done',
    details: {
      model: config.model,
      promptCharacters,
      originalPromptCharacters: prompt.length,
      maxNewTokens: generationOptions.maxNewTokens,
      contextTokenLimit: generationOptions.contextTokenLimit,
      memory: await snapshotMobileMemory(PoutineDiagnostics, 'mobile_mlx_import_done'),
    },
  })
  recordRuntimeBreadcrumb({
    category: 'model',
    event: 'mobile_mlx_run_prompt_start',
    details: {
      model: config.model,
      promptCharacters,
      originalPromptCharacters: prompt.length,
      maxNewTokens: generationOptions.maxNewTokens,
      contextTokenLimit: generationOptions.contextTokenLimit,
      memory: await snapshotMobileMemory(PoutineDiagnostics, 'mobile_mlx_run_prompt_start'),
    },
  })
  let result: Awaited<ReturnType<typeof PoutineMLX.runPrompt>>
  try {
    result = await PoutineMLX.runPrompt({
      modelId: config.model,
      prompt: boundedPrompt.prompt,
      instructions: boundedPrompt.instructions,
      history: boundedPrompt.history,
      maxNewTokens: generationOptions.maxNewTokens,
      contextTokenLimit: generationOptions.contextTokenLimit,
    })
  } catch (error) {
    recordRuntimeBreadcrumb({
      category: 'model',
      event: 'mobile_mlx_run_prompt_error',
      details: {
        model: config.model,
        promptCharacters,
        originalPromptCharacters: prompt.length,
        maxNewTokens: generationOptions.maxNewTokens,
        contextTokenLimit: generationOptions.contextTokenLimit,
        memory: await snapshotMobileMemory(PoutineDiagnostics, 'mobile_mlx_run_prompt_error'),
        error: errorMessage(error),
      },
    })
    throw error
  }
  const content = stripModelThinking(result.text)
  recordRuntimeBreadcrumb({
    category: 'model',
    event: 'mobile_mlx_run_prompt_done',
    details: {
      model: config.model,
      promptCharacters,
      originalPromptCharacters: prompt.length,
      responseCharacters: content.length,
      maxNewTokens: generationOptions.maxNewTokens,
      contextTokenLimit: generationOptions.contextTokenLimit,
      durationSeconds: result.durationSeconds,
      memory: await snapshotMobileMemory(PoutineDiagnostics, 'mobile_mlx_run_prompt_done'),
    },
  })
  const inputTokens = Math.ceil(promptCharacters / 4)
  const outputTokens = estimateTokens(content)
  return aiResponse(content, inputTokens, outputTokens, Math.round(result.durationSeconds * 1000), boundedPrompt.newestTruncated
    ? { contextWindow: { modelName: config.model, inputTokens, outputTokens, promptTruncated: true } }
    : {})
}

/** On-device MLX: one request, one event (the plugin does not stream). */
export const mobileMlxChatProvider: ChatProvider = {
  kinds: ['mlx'],
  local: true,
  async *stream(request) {
    const response = await runMobileMlx(request)
    yield response
    return response
  },
  complete: runMobileMlx,
}
