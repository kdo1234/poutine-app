import type { ChatMessage, ModelConfig } from '../domain/types'
import { ollamaOptionPresets, type AiRequestOptions } from '../services/ai'

/**
 * Adds the no-think guard to the last user message for deterministic calls to Ollama
 * reasoning models (qwen3, deepseek-r1). Pure; shared by the eval runner and the app's
 * extraction requests without loading the eval hook.
 */
export function taskEvalMessagesForModel(model: ModelConfig, messages: ChatMessage[], requestOptions: AiRequestOptions) {
  const deterministic = requestOptions.ollamaOptions === ollamaOptionPresets.deterministic
  const needsNoThinkGuard = model.provider === 'ollama' && /^(qwen3(?::|\.|$)|deepseek-r1(?::|$))/i.test(model.model)
  if (!deterministic || !needsNoThinkGuard) return messages
  return messages.map((message, index) => index === messages.length - 1 && message.role === 'user'
    ? {
      ...message,
      content: [
        '/no_think',
        'Return the final YAML or JSON answer immediately. Do not explain, reason, analyze, include rationale, or wrap the answer in Markdown fences.',
        '',
        message.content,
      ].join('\n'),
    }
    : message)
}
