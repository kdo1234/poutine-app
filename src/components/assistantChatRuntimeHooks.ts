import { useAuiState } from '@assistant-ui/store'
import { createContext, useContext } from 'react'
import type { WorkspaceOpenMode } from '../app/types'

export interface AssistantRuntimeContextValue {
  promptHistory: string[]
  onRememberPrompt: (text: string) => void
  vaultPath: string
  onOpenObjectReference?: (id: string, mode?: WorkspaceOpenMode) => void
  objectReferenceLabel?: (id: string) => string
  /** When set, a bare id in chat text links only if this returns true (B3). */
  objectReferenceExists?: (id: string) => boolean
}

export const AssistantRuntimeContext = createContext<AssistantRuntimeContextValue | null>(null)

export function useAssistantRuntimeContext() {
  const context = useContext(AssistantRuntimeContext)
  if (!context) throw new Error('Assistant UI runtime is not mounted.')
  return context
}

function useCurrentThreadItem() {
  return useAuiState((state) => {
    if (state.threadListItem) return state.threadListItem
    const mainThreadId = state.threads?.mainThreadId
    if (!mainThreadId) return undefined
    return state.threads?.threadItems.find((item) => item.id === mainThreadId || item.remoteId === mainThreadId)
  })
}

export function useCurrentThreadTitle(fallback = '') {
  return useCurrentThreadItem()?.title ?? fallback
}

export function useCurrentThreadRemoteId() {
  return useAuiState((state) => {
    if (state.threadListItem) return state.threadListItem.remoteId ?? state.threadListItem.id
    const mainThreadId = state.threads?.mainThreadId
    if (!mainThreadId) return ''
    const thread = state.threads?.threadItems.find((item) => item.id === mainThreadId || item.remoteId === mainThreadId)
    return thread?.remoteId ?? mainThreadId
  })
}

export function useThreadMessages() {
  return useAuiState((state) => state.thread?.messages ?? [])
}

export function useThreadIsRunning() {
  return useAuiState((state) => state.thread?.isRunning ?? false)
}

export function useComposerText() {
  return useAuiState((state) => state.thread?.composer?.text ?? '')
}
