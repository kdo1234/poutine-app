/**
 * The SessionContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { Dispatch, SetStateAction } from 'react'
import type { SessionDocument } from '../../domain/types'
import type { VaultRecord } from '../../platform/vaultIdentity'

export interface SessionApi {
  session: SessionDocument
  setSession: Dispatch<SetStateAction<SessionDocument>>
  windowId: string
  setWindowId: Dispatch<SetStateAction<string>>
  vaultId: string
  setVaultId: Dispatch<SetStateAction<string>>
  vaultRegistry: Record<string, VaultRecord>
  setVaultRegistry: Dispatch<SetStateAction<Record<string, VaultRecord>>>
  currentUserDraft: string
  setCurrentUserDraft: Dispatch<SetStateAction<string>>
  systemPromptDraft: string
  setSystemPromptDraft: Dispatch<SetStateAction<string>>
}
