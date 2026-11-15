import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { createObjectRepository } from '../../services/objectRepository'
import type { ReindexStatus } from '../types'
import { useVaultSettings } from './VaultSettingsContextHooks'
import { useRelatedFilters } from '../useRelatedFilters'
import { ServerConnectionError } from '../../services/ai'
import { confirmDestructiveAction, confirmDestructiveChoice } from '../../platform/confirmDestructive'
import { objectDeleteConfirmation } from '../../services/remoteSyncConfig'
import { vaultSettingsKeyFor } from '../../services/vaultSettings'
import { WorkspaceInnerProvider } from './WorkspaceContextHooks'
import { useSession } from './SessionContextHooks'
import { ReadModelProvider } from '../readModel/ReadModelContext'
import { appErrorEntry } from '../../services/vaultFileErrorMessage'
import type { WorkspaceApi } from './WorkspaceContextTypes'
import { moveProjectChildrenOffer } from './moveProjectChildrenOffer'

export type { RelatedFiltersApi,   } from './relatedFiltersTypes'

/** Archiving a parent: Return keeps "This" (choice 0). "Whole subtree" is choice 1. */
function archiveSubtreeOffer() {
  return {
    title: 'Archive',
    message: 'Archive this, or the whole subtree.',
    choices: ['This', 'Whole subtree'],
    defaultChoice: 0,
    cancelTitle: 'Cancel',
  }
}

export interface WorkspaceProviderProps {
  children: ReactNode
}

export function WorkspaceProvider({ children }: WorkspaceProviderProps) {
  const { vaultId } = useSession()
  return (
    <ReadModelProvider primaryVaultId={vaultId}>
      <WorkspaceServices>{children}</WorkspaceServices>
    </ReadModelProvider>
  )
}

function WorkspaceServices({ children }: { children: ReactNode }) {
  const { vaultPath, showAppError } = useVaultSettings()
  const { vaultId } = useSession()
  const [reindexStatus, setReindexStatus] = useState<ReindexStatus>({ phase: 'idle', label: 'Rebuild Index' })
  const relatedFilters = useRelatedFilters()
  const objectRepository = useMemo(() => createObjectRepository(vaultPath), [vaultPath])
  const [expandedTextareas, setExpandedTextareas] = useState<Record<string, boolean>>({})
  // PV6: while Remote Sync is on, every delete says the remote keeps the history.
  // NF8/FR78: inbound body links are named in front of that sentence.
  const confirmDelete = useCallback(async (label: string) => confirmDestructiveAction(await objectDeleteConfirmation(label, vaultSettingsKeyFor({ vaultId }, vaultPath))), [vaultId, vaultPath])
  const offerMoveProjectChildren = useCallback((name: string) => confirmDestructiveChoice(moveProjectChildrenOffer(name)), [])
  const offerArchiveScope = useCallback(() => confirmDestructiveChoice(archiveSubtreeOffer()), [])
  const showServerConnectionError = useCallback((error: unknown) => {
    if (!(error instanceof ServerConnectionError)) return
    showAppError(appErrorEntry(error.server, error, 'server-unreachable'), { supersedes: 'connect' })
  }, [showAppError])

  const value = useMemo<WorkspaceApi>(() => ({
    objectRepository,
    reindexStatus,
    setReindexStatus,
    confirmDelete,
    offerMoveProjectChildren,
    offerArchiveScope,
    showServerConnectionError,
    relatedFilters,
    expandedTextareas,
    setExpandedTextareas,
  }), [
    objectRepository,
    reindexStatus,
    setReindexStatus,
    confirmDelete,
    offerMoveProjectChildren,
    offerArchiveScope,
    showServerConnectionError,
    relatedFilters,
    expandedTextareas,
    setExpandedTextareas,
  ])
  return <WorkspaceInnerProvider value={value}>{children}</WorkspaceInnerProvider>
}
