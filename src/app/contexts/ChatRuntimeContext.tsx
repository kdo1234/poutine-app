import { useMemo, type ReactNode } from 'react'
import { ChatSourceStoreContext, ChatContinueContext, ChatDeleteContext, ChatRuntimeInnerProvider } from './ChatRuntimeContextHooks'
import { useVaultSettings } from './VaultSettingsContextHooks'
import type { RunDeleteSet } from '../deleteOperationRunner'
import { appChatDeleteApi } from '../orchestrators/chatDeleteOrchestrator'
import { chatSourceStore, releaseSourceFromChat } from '../orchestrators/chatSourceStore'
import { appChatContinue } from '../orchestrators/chatContinueOrchestrator'
import type { DeleteOperationPorts } from '../objectDeleteOperation'
import type { ObjectMutationReport, SaveManyRequest } from '../objectMutationCoordinator'
import type { DeleteGatePorts, DeleteTarget } from '../deleteGate'
import type { AssistantAdapter, ChatRuntimeApi } from './ChatRuntimeContextTypes'

/**
 * Single ChatRuntime provider rendered inside AppShellInner. Receives the
 * closure-dependent `assistantAdapter` as a prop and exposes it via context.
 */
export interface ChatRuntimeProviderProps {
  children: ReactNode
  assistantAdapter: AssistantAdapter
  /** The object mutation path the chat delete (D5) and the attachment store (slice B) write the chat's attachments through. */
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  /** The ports of the one delete check: a chat that a note links to isn't deleted. */
  deleteGatePorts: () => DeleteGatePorts
  /** The one delete operation (a chat and its attachments, one undo). */
  runDeleteSet: RunDeleteSet
  /** The blocked dialog's "Archive instead" and linker button. */
  archiveTargets: (targets: readonly DeleteTarget[]) => Promise<void>
  openDeleteLinker: (kind: string, id: string) => void
  /** The delete operation's ports: Continue takes back the attachments it copied when the copy fails. */
  deleteOperationPorts: () => DeleteOperationPorts
}

export function ChatRuntimeProvider({ children, assistantAdapter, saveManyObjectMutations, deleteGatePorts, runDeleteSet, archiveTargets, openDeleteLinker, deleteOperationPorts }: ChatRuntimeProviderProps) {
  const value = useMemo<ChatRuntimeApi>(() => ({ assistantAdapter }), [assistantAdapter])
  const { vaultPath } = useVaultSettings()
  const chatDelete = useMemo(() => appChatDeleteApi({ vaultPath, gatePorts: deleteGatePorts, runDeleteSet, archiveTargets, openObject: openDeleteLinker, releaseChatOwned: (id) => releaseSourceFromChat({ vaultPath, saveMany: saveManyObjectMutations }, id) }), [vaultPath, deleteGatePorts, runDeleteSet, archiveTargets, openDeleteLinker, saveManyObjectMutations])
  const attachmentStore = useMemo(() => chatSourceStore({ vaultPath, saveMany: saveManyObjectMutations }), [vaultPath, saveManyObjectMutations])
  const continueChat = useMemo(() => appChatContinue({ vaultPath, saveMany: saveManyObjectMutations, deleteOperationPorts }), [vaultPath, saveManyObjectMutations, deleteOperationPorts])
  return (
    <ChatRuntimeInnerProvider value={value}>
      <ChatDeleteContext.Provider value={chatDelete}>
        <ChatSourceStoreContext.Provider value={attachmentStore}>
          <ChatContinueContext.Provider value={continueChat}>{children}</ChatContinueContext.Provider>
        </ChatSourceStoreContext.Provider>
      </ChatDeleteContext.Provider>
    </ChatRuntimeInnerProvider>
  )
}
