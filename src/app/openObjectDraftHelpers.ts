import { taskToEditorDraft } from './appHelpers'
import type { ObjectKind, TaskRecord, TranscriptRecord } from '../domain/types'
import { transcriptDraftFields } from './transcriptDraftFields'
import type { OpenFocusOptions, WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from './types'

export interface OpenObjectDraftHelpersDeps {
  /** The window's mounted vault — draft panels open scoped to it (Phase 8 D2). */
  sessionVaultId: string
  patchDrafts: (key: string, patch: Record<string, unknown>) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  setActiveWorkspaceSection: (section: WorkspaceSection) => void
  setWorkspacePanels: (updater: (current: WorkspacePanel[]) => WorkspacePanel[]) => void
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode, navigation?: 'push' | 'history', focusOptions?: OpenFocusOptions) => void
}

export interface OpenObjectDraftHelpers {
  openTaskDraft: (task: TaskRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions) => void
  openTranscriptDraft: (record: TranscriptRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions) => void
}

export function makeOpenObjectDraftHelpers(deps: OpenObjectDraftHelpersDeps): OpenObjectDraftHelpers {
  // The draft holds the task's reference ids (KIND-3); the fields show their current labels.
  function openTaskDraft(task: TaskRecord, options: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions = {}) {
    deps.patchDrafts(task.id, taskToEditorDraft(task))
    deps.setSelectedObjectId('task', task.id)
    if (options.focus ?? true) {
      deps.openObjectPanel({ id: `task:${task.id}`, vaultId: deps.sessionVaultId, type: 'task', taskId: task.id }, options.mode, 'push', { moveFocus: options.moveFocus })
    } else {
      deps.setActiveWorkspaceSection('tasks')
      deps.setWorkspacePanels((current) => current.some((panel) => panel.id === 'list:tasks') ? current : [...current, { id: 'list:tasks', vaultId: deps.sessionVaultId, type: 'list', section: 'tasks' }])
    }
  }

  function openTranscriptDraft(record: TranscriptRecord, options: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions = {}) {
    deps.patchDrafts(record.id, transcriptDraftFields(record))
    deps.setSelectedObjectId('transcript', record.id)
    if (options.focus ?? true) {
      deps.openObjectPanel({ id: `transcript:${record.id}`, vaultId: deps.sessionVaultId, type: 'transcript', transcriptId: record.id }, options.mode, 'push', { moveFocus: options.moveFocus })
    } else {
      deps.setActiveWorkspaceSection('transcripts')
      deps.setWorkspacePanels((current) => current.some((panel) => panel.id === 'list:transcripts') ? current : [...current, { id: 'list:transcripts', vaultId: deps.sessionVaultId, type: 'list', section: 'transcripts' }])
    }
  }

  return { openTaskDraft, openTranscriptDraft }
}
