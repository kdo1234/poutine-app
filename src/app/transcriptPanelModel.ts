import type { ObjectReferenceResolution } from '../domain/referenceResolution'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { TranscriptRecord } from '../domain/types'

export type TranscriptPanelModel = {
  /** The project draft: the picked id, or text never picked (KIND-3). */
  projectValue: string
  linkedProjectId: string
  /** The task draft: the picked id, or text never picked. */
  taskValue: string
  linkedTaskId: string
  /** A message when the read model cannot answer labels, '' otherwise. */
  referenceError: string
}

/** The transcript's project and task reference drafts: the ids they hold (the fields show
 *  each id's current label), never a name matched against the vault. */
export function selectTranscriptPanelModel(record: TranscriptRecord, deps: {
  references: ObjectReferenceResolution
  draftField: <T>(id: string, field: string, fallback: T) => T
}): TranscriptPanelModel {
  const projectValue = deps.draftField(record.id, 'projectId', record.projectId ?? '')
  const taskValue = deps.draftField(record.id, 'taskId', record.taskId ?? '')
  return {
    projectValue,
    linkedProjectId: referenceDraftValueId(projectValue, 'project'),
    taskValue,
    linkedTaskId: referenceDraftValueId(taskValue, 'task'),
    referenceError: deps.references.error,
  }
}
