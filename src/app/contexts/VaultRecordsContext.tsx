import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { WorkspaceObject } from '../../domain/types'
import { indexRecordsById, recordsByKind } from '../../domain/workspaceObjects'
import { CoreInnerProvider, FullInnerProvider, PanelHelpersInnerProvider, useVaultRecordsCore } from './vaultRecordsContextObjects'
import type { VaultRecordsCoreApi, VaultRecordsApi, VaultRecordsBridgeSlice, VaultRecordPanelHelpers } from './VaultRecordsContextTypes'

export interface VaultRecordsProviderProps {
  children: ReactNode
}

/**
 * Outer, self-sourcing core provider. Lifted to outer AppShell stack.
 */
export function VaultRecordsProvider({ children }: VaultRecordsProviderProps) {
  const [workspaceObjects, setWorkspaceObjects] = useState<WorkspaceObject[]>([])
  const [persistedObjectIds, setPersistedObjectIds] = useState<Set<string>>(new Set())
  const [persistedObjectIdsKnown, setPersistedObjectIdsKnown] = useState(false)

  const records = useMemo(() => recordsByKind(workspaceObjects), [workspaceObjects])

  const byId = useMemo(() => indexRecordsById(records), [records])

  const isWorkspaceObjectPersisted = useCallback((objectId: string | undefined) => {
    return Boolean(objectId && persistedObjectIds.has(objectId))
  }, [persistedObjectIds])

  const value = useMemo<VaultRecordsCoreApi>(() => ({
    workspaceObjects,
    setWorkspaceObjects,
    persistedObjectIds,
    setPersistedObjectIds,
    persistedObjectIdsKnown,
    setPersistedObjectIdsKnown,
    records,
    byId,
    isWorkspaceObjectPersisted,
  }), [
    workspaceObjects,
    persistedObjectIds,
    persistedObjectIdsKnown,
    records,
    byId,
    isWorkspaceObjectPersisted,
  ])

  // Records of the primary vault; the mounted-vault session (mountedVaultSession.ts)
  // is the one vaultId-keyed owner of every mounted vault's records.
  return <CoreInnerProvider value={value}>{children}</CoreInnerProvider>
}

/**
 * Bridge provider rendered inside AppShellInner. Merges the upstream core
 * slice (read via useVaultRecordsCore) with the closure-dependent helpers to
 * produce the combined VaultRecordsApi.
 */
export interface VaultRecordsBridgeProviderProps extends VaultRecordsBridgeSlice {
  children: ReactNode
}

export function VaultRecordsBridgeProvider({
  children,
  recordForPanel,
  panelPersonName,
  panelProjectName,
  taskEditorDraft,
  rawPathForObject,
  transcriptProjectDraftValue,
  transcriptTaskDraftValue,
  transcriptProjectIdFor,
  transcriptTaskIdFor,
  projectParticipantIdsFor,
  personPanelId,
  compareTasksBySequence,
  compareNotesByTaskSequence,
}: VaultRecordsBridgeProviderProps) {
  const data = useVaultRecordsCore()
  const panelHelpers = useMemo<VaultRecordPanelHelpers>(() => ({
    recordForPanel,
    panelPersonName,
    panelProjectName,
    taskEditorDraft,
    rawPathForObject,
      transcriptProjectDraftValue,
    transcriptTaskDraftValue,
    transcriptProjectIdFor,
    transcriptTaskIdFor,
    projectParticipantIdsFor,
    personPanelId,
    compareTasksBySequence,
    compareNotesByTaskSequence,
    isWorkspaceObjectPersisted: data.isWorkspaceObjectPersisted,
  }), [
    compareNotesByTaskSequence,
    compareTasksBySequence,
    data.isWorkspaceObjectPersisted,
    panelPersonName,
    panelProjectName,
    personPanelId,
    projectParticipantIdsFor,
    rawPathForObject,
    taskEditorDraft,
    recordForPanel,
    transcriptProjectDraftValue,
    transcriptProjectIdFor,
    transcriptTaskDraftValue,
    transcriptTaskIdFor,
  ])
  const value = useMemo<VaultRecordsApi>(() => ({
    ...data,
    recordForPanel,
    panelPersonName,
    panelProjectName,
    taskEditorDraft,
    rawPathForObject,
      transcriptProjectDraftValue,
    transcriptTaskDraftValue,
    transcriptProjectIdFor,
    transcriptTaskIdFor,
    projectParticipantIdsFor,
    personPanelId,
    compareTasksBySequence,
    compareNotesByTaskSequence,
  }), [
    compareNotesByTaskSequence,
    compareTasksBySequence,
    data,
    panelPersonName,
    panelProjectName,
    personPanelId,
    projectParticipantIdsFor,
    rawPathForObject,
    taskEditorDraft,
    recordForPanel,
    transcriptProjectDraftValue,
    transcriptProjectIdFor,
    transcriptTaskDraftValue,
    transcriptTaskIdFor,
  ])
  return (
    <PanelHelpersInnerProvider value={panelHelpers}>
      <FullInnerProvider value={value}>{children}</FullInnerProvider>
    </PanelHelpersInnerProvider>
  )
}
