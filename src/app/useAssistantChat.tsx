import type { ChatModelAdapter, ChatModelRunResult } from '@assistant-ui/react'
import { memoizedImport } from '../domain/memoizedImport'
import type { UseAssistantChatDeps } from './assistantChatAdapter'

export type { AssistantCommandResult, UseAssistantChatDeps } from './assistantChatAdapter'

type AssistantChatAdapterModule = typeof import('./assistantChatAdapter')
let adapterModule: AssistantChatAdapterModule | null = null
const adapterLoad: { current: Promise<AssistantChatAdapterModule> | null } = { current: null }

/** Loads the adapter implementation; `main.tsx` calls this when the app goes idle. */
export async function preloadAssistantChatAdapter() {
  adapterModule = await memoizedImport(adapterLoad, () => import('./assistantChatAdapter'))
  return adapterModule
}

/**
 * The shell's chat model adapter. Its implementation (`assistantChatAdapter.tsx`: slash
 * commands, extraction, tool context, model streaming) is not in the startup chunk; once
 * loaded, a run starts synchronously exactly as before. Each render's adapter closes over
 * that render's deps.
 */
export function useAssistantChat(deps: UseAssistantChatDeps) {
  const assistantAdapter: ChatModelAdapter = {
    async *run(options) {
      const loaded = adapterModule ?? await preloadAssistantChatAdapter()
      yield* loaded.createAssistantChatAdapter(deps).run(options) as AsyncGenerator<ChatModelRunResult, void>
    },
  }
  return { assistantAdapter }
}
