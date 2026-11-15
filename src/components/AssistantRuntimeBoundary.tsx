import { AuiProvider } from '@assistant-ui/store'
import { Suspense, useCallback, useMemo, useState, type ReactNode } from 'react'
import type { ChatModelAdapter } from '@assistant-ui/react'
import type { AssistantUiClient } from './AssistantChatRuntime'
import { AssistantRuntimeContext } from './assistantChatRuntimeHooks'
import type { WorkspaceOpenMode } from '../app/types'
import { AssistantRuntimeReadyContext, AssistantRuntimeHost } from './assistantRuntimeReady'

interface AssistantRuntimeBoundaryProps {
  adapter: ChatModelAdapter
  vaultPath: string
  preferredNewChatId?: string
  onOpenObjectReference?: (id: string, mode?: WorkspaceOpenMode) => void
  objectReferenceLabel?: (id: string) => string
  objectReferenceExists?: (id: string) => boolean
  children: ReactNode
}

export function AssistantRuntimeBoundary({ adapter, vaultPath, preferredNewChatId, onOpenObjectReference, objectReferenceLabel, objectReferenceExists, children }: AssistantRuntimeBoundaryProps) {
  const [promptHistory, setPromptHistory] = useState<string[]>([])
  const rememberPrompt = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    setPromptHistory((current) => [trimmed, ...current.filter((item) => item !== trimmed)].slice(0, 40))
  }, [])
  const [client, setClient] = useState<AssistantUiClient | null>(null)
  const contextValue = useMemo(() => ({ promptHistory, onRememberPrompt: rememberPrompt, vaultPath, onOpenObjectReference, objectReferenceLabel, objectReferenceExists }), [promptHistory, rememberPrompt, vaultPath, onOpenObjectReference, objectReferenceLabel, objectReferenceExists])

  return (
    <>
      {/* Outside the shell AuiProvider: the runtime hooks must not see the client they create
          (useRemoteThreadListRuntime treats an enclosing thread list as nesting). */}
      <Suspense fallback={null}>
        <AssistantRuntimeHost adapter={adapter} vaultPath={vaultPath} preferredNewChatId={preferredNewChatId} rememberPrompt={rememberPrompt} onClient={setClient} />
      </Suspense>
      {/* No client until the runtime chunk has loaded; every reader is gated on readiness. (Not the
          store's default-client Proxy: React's dev render logging inspects changed props, and
          WebKit rejects that Proxy's property descriptors.) */}
      <AuiProvider value={client as AssistantUiClient}>
        <AssistantRuntimeReadyContext.Provider value={client !== null}>
          <AssistantRuntimeContext.Provider value={contextValue}>
            {children}
          </AssistantRuntimeContext.Provider>
        </AssistantRuntimeReadyContext.Provider>
      </AuiProvider>
    </>
  )
}
