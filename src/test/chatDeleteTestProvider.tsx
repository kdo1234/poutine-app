import { useMemo, type ReactNode } from 'react'
import type { RunDeleteSet } from '../app/deleteOperationRunner'
import { ChatDeleteContext } from '../app/contexts/ChatRuntimeContextHooks'
import { appChatDeleteApi } from '../app/orchestrators/chatDeleteOrchestrator'

/**
 * The app's chat delete (D5) for a component test: the real check and confirm, over a delete
 * operation that always lands.
 */
export function ChatDeleteTestProvider({ vaultPath = '/vault', runDeleteSet = async () => true, children }: { vaultPath?: string; runDeleteSet?: RunDeleteSet; children: ReactNode }) {
  const api = useMemo(() => appChatDeleteApi({
    vaultPath,
    gatePorts: () => ({ settleWrites: async () => {}, indexCaughtUp: async () => true, blockingRefs: async () => [], readLinker: async () => ({ status: 'absent' }), otherHolders: async () => [] }),
    runDeleteSet,
    archiveTargets: async () => {},
    openObject: () => {},
    releaseChatOwned: async () => {},
  }), [vaultPath, runDeleteSet])
  return <ChatDeleteContext.Provider value={api}>{children}</ChatDeleteContext.Provider>
}
