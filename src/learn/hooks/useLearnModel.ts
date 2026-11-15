import { useCallback } from 'react'
import { useOptionalModelConfig } from '../../app/contexts/ModelConfigContextHooks'
import { chatMessage } from '../../domain/chatMessages'
import { createShortId } from '../../domain/ids'
import { ollamaOptionPresets, runModel } from '../../services/ai'
import { modelFromResolve } from '../../services/resolveModel'

/**
 * One prompt to the chat model Poutine is configured with (PLAN.md §16.1 item 3), for Explain it
 * back. Undefined when no model config is available; rejects when the model can't be reached, so
 * the caller falls back to self-grading.
 */
export function useLearnModel(): ((prompt: string) => Promise<string>) | undefined {
  const config = useOptionalModelConfig()
  const selectedModel = config?.selectedModel
  const ollamaBaseUrl = config?.ollamaBaseUrl
  const ask = useCallback(
    async (prompt: string) => {
      if (!selectedModel) throw new Error('No chat model is configured.')
      const model = modelFromResolve({ kind: 'background', selected: selectedModel, ollamaBaseUrl: ollamaBaseUrl ?? '' })
      const response = await runModel(
        model,
        [chatMessage(createShortId('chat'), 'user', prompt)],
        undefined, // the key is injected in main (secret store)
        undefined,
        { ollamaOptions: ollamaOptionPresets.deterministic, ollamaThink: false },
      )
      return response.content
    },
    [selectedModel, ollamaBaseUrl],
  )
  return selectedModel ? ask : undefined
}
