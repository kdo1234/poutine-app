/**
 * The VaultRecordsContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { KindRecords, RecordsById } from '../../domain/workspaceObjects'
import type { Dispatch, SetStateAction } from 'react'
import type { NoteRecord, ObjectKind, ProjectRecord, TaskRecord, TranscriptRecord, WorkspaceObject } from '../../domain/types'
import type { TaskEditorDraft } from '../types'

/**
 * Core slice owned by the outer VaultRecordsProvider (lifted to outer AppShell).
 *
 * This is self-sourcing: workspaceObjects + persistedObjectIds are useState
 * here, groupings/indices are useMemo'd here. AppShellInner reads via
 * useVaultRecordsCore() and writes via setWorkspaceObjects/setPersistedObjectIds.
 */
export interface VaultRecordsCoreApi {
  workspaceObjects: WorkspaceObject[]
  setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>>
  persistedObjectIds: Set<string>
  setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>>
  /** False until the read model listed the vault's persisted ids, and while that listing failed: "unknown", never "none". */
  persistedObjectIdsKnown: boolean
  setPersistedObjectIdsKnown: Dispatch<SetStateAction<boolean>>

  records: KindRecords

  byId: RecordsById

  isWorkspaceObjectPersisted: (objectId: string | undefined) => boolean
}

/**
 * Combined VaultRecords API exposed to consumers. Includes the owned core slice
 * plus the per-panel/raw-text bridge slice (still injected by AppShellInner
 * because it closes over downstream VaultDrafts/References state).
 */
import type { RecordForPanel } from '../objectStateHelperDeps'
export interface VaultRecordsApi extends VaultRecordsCoreApi {
  recordForPanel: RecordForPanel
  panelPersonName: (panel: { personId: string }) => string
  panelProjectName: (panel: { projectId: string }) => string

  taskEditorDraft: (task: TaskRecord) => TaskEditorDraft


  rawPathForObject: (kind: ObjectKind, id: string) => string



  transcriptProjectDraftValue: (record: TranscriptRecord) => string
  transcriptTaskDraftValue: (record: TranscriptRecord) => string
  transcriptProjectIdFor: (record: TranscriptRecord) => string
  transcriptTaskIdFor: (record: TranscriptRecord) => string

  projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]

  personPanelId: (person: string) => string

  compareTasksBySequence: (left: TaskRecord, right: TaskRecord) => number
  compareNotesByTaskSequence: (left: NoteRecord, right: NoteRecord) => number
}

/**
 * Bridge slice injected by AppShellInner. These all close over downstream
 * VaultDrafts/References state. Once those providers are promoted above
 * VaultRecords, this slice can be folded back into the owning provider.
 */
export interface VaultRecordsBridgeSlice {
  recordForPanel: VaultRecordsApi['recordForPanel']
  panelPersonName: VaultRecordsApi['panelPersonName']
  panelProjectName: VaultRecordsApi['panelProjectName']
  taskEditorDraft: VaultRecordsApi['taskEditorDraft']
  rawPathForObject: VaultRecordsApi['rawPathForObject']
  transcriptProjectDraftValue: VaultRecordsApi['transcriptProjectDraftValue']
  transcriptTaskDraftValue: VaultRecordsApi['transcriptTaskDraftValue']
  transcriptProjectIdFor: VaultRecordsApi['transcriptProjectIdFor']
  transcriptTaskIdFor: VaultRecordsApi['transcriptTaskIdFor']
  projectParticipantIdsFor: VaultRecordsApi['projectParticipantIdsFor']
  personPanelId: VaultRecordsApi['personPanelId']
  compareTasksBySequence: VaultRecordsApi['compareTasksBySequence']
  compareNotesByTaskSequence: VaultRecordsApi['compareNotesByTaskSequence']
}

export type VaultRecordPanelHelpers = VaultRecordsBridgeSlice & Pick<VaultRecordsCoreApi, 'isWorkspaceObjectPersisted'>
