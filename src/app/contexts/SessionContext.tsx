import { useMemo, useState, type ReactNode } from 'react'
import type { SessionDocument } from '../../domain/types'
import { emptySession } from '../../data/sample'
import { defaultVaultSettings } from '../../services/vaultSettings'
import type { VaultRecord } from '../../platform/vaultIdentity'
import { SessionInnerProvider } from './SessionContextHooks'
import type { SessionApi } from './SessionContextTypes'

export interface SessionProviderProps {
  children: ReactNode
}

export function SessionProvider({ children }: SessionProviderProps) {
  const [session, setSession] = useState<SessionDocument>(emptySession)
  const [windowId, setWindowId] = useState('')
  const [vaultId, setVaultId] = useState('')
  const [vaultRegistry, setVaultRegistry] = useState<Record<string, VaultRecord>>({})
  const [currentUserDraft, setCurrentUserDraft] = useState(defaultVaultSettings.currentUserId)
  const [systemPromptDraft, setSystemPromptDraft] = useState(defaultVaultSettings.systemPrompt)
  const value = useMemo<SessionApi>(() => ({
    session,
    setSession,
    windowId,
    setWindowId,
    vaultId,
    setVaultId,
    vaultRegistry,
    setVaultRegistry,
    currentUserDraft,
    setCurrentUserDraft,
    systemPromptDraft,
    setSystemPromptDraft,
  }), [
    session,
    windowId,
    vaultId,
    vaultRegistry,
    currentUserDraft,
    systemPromptDraft,
  ])
  return <SessionInnerProvider value={value}>{children}</SessionInnerProvider>
}
