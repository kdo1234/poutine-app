/**
 * The ChatRuntimeContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { useAssistantChat } from '../useAssistantChat'

/**
 * Combined ChatRuntime API exposed to consumers. Wraps the closure-dependent
 * `assistantAdapter` produced by {@link useAssistantChat}.
 */
type AssistantChatRuntime = ReturnType<typeof useAssistantChat>

export type AssistantAdapter = AssistantChatRuntime['assistantAdapter']

export interface ChatRuntimeApi {
  assistantAdapter: AssistantAdapter
}
