import { createContext, useContext } from 'react'
import { preloadableLazy } from './preloadableLazy'

/**
 * Shell-level chat runtime boundary, in the startup chunk. The assistant-ui runtime itself
 * (`AssistantRuntimeHost`: @assistant-ui/core, assistant-stream, thread list adapter) is a lazy
 * chunk (U5 startup bundle budget). This boundary keeps one `AuiProvider` around the app whose
 * value switches from the default client to the host's client when the chunk has loaded, so
 * the tree keeps its shape and nothing remounts. Components that read the runtime render
 * through `lazyChatChrome.tsx`, which waits for `useAssistantRuntimeReady()`.
 */
export const AssistantRuntimeReadyContext = createContext(false)

export function useAssistantRuntimeReady() {
  return useContext(AssistantRuntimeReadyContext)
}

export const AssistantRuntimeHost = preloadableLazy('AssistantRuntimeHost', async () => (await import('./AssistantChatRuntime')).AssistantRuntimeHost)

export function preloadAssistantRuntime() {
  return AssistantRuntimeHost.preload()
}
