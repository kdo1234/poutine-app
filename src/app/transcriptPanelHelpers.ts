import { referenceDraftValueId, referenceListDraftIds } from '../domain/referenceDraft'
import type { ReadModelView } from '../services/readModel/client/types'
import type { DraftFieldReader } from './objectStateHelperDeps'
import type { ProjectRecord, TranscriptRecord } from '../domain/types'
import { transcriptRecordForId } from './transcriptPanelRecord'

export const transcriptNotLoadedMessage = 'The transcript has not loaded yet, so it was not saved.'

export interface TranscriptPanelHelpersDeps {
  /** Loaded transcripts: only the open transcript panel's own record is looked up here. */
  transcriptRecords: TranscriptRecord[]
  /** The render-time view project and task ids and labels resolve through (whole vault), as the panel shows them. */
  readModelView: ReadModelView | null | undefined
  draftField: (key: string, field: string, fallback: unknown) => unknown
  hasDraft: (key: string, field: string) => boolean
}

export interface TranscriptPanelHelpers {
  transcriptRecordForId: (id: string) => TranscriptRecord | null
  transcriptProjectDraftValue: (record: TranscriptRecord) => string
  transcriptTaskDraftValue: (record: TranscriptRecord) => string
  transcriptProjectIdFor: (record: TranscriptRecord) => string
  transcriptTaskIdFor: (record: TranscriptRecord) => string
  projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]
  /**
   * The same helpers over another view: an event (a transcript save) computes
   * `transcriptRecordForId` inside
   * `resolveReadModelView(reader, (view) => transcriptHelpersFor(view)…)`, so every
   * label and id it needs is answered, never a render answer that has not arrived.
   * `draftField` (a `draftFieldSnapshot`) freezes the drafts the event saw across those passes.
   */
  transcriptHelpersFor: (view: ReadModelView | null | undefined, draftField?: DraftFieldReader) => Omit<TranscriptPanelHelpers, 'transcriptHelpersFor'>
}

export function makeTranscriptPanelHelpers(deps: TranscriptPanelHelpersDeps): TranscriptPanelHelpers {
  return {
    ...transcriptPanelHelpersOver(deps, deps.readModelView),
    transcriptHelpersFor: (view, draftField) => transcriptPanelHelpersOver(draftField ? {
      ...deps,
      draftField,
      hasDraft: (key, field) => draftField<unknown>(key, field, undefined) !== undefined,
    } : deps, view),
  }
}

function transcriptPanelHelpersOver(deps: TranscriptPanelHelpersDeps, _view: ReadModelView | null | undefined): Omit<TranscriptPanelHelpers, 'transcriptHelpersFor'> {
  const { transcriptRecords, draftField, hasDraft } = deps
  const recordContext = { lookup: (id: string) => transcriptRecords.find((record) => record.id === id), draftField, hasDraft }

  // Reference drafts hold ids (KIND-3): the draft value is the id, or text never picked.
  function transcriptProjectDraftValue(record: TranscriptRecord) {
    return draftField(record.id, 'projectId', record.projectId ?? '') as string
  }

  function transcriptTaskDraftValue(record: TranscriptRecord) {
    return draftField(record.id, 'taskId', record.taskId ?? '') as string
  }

  function transcriptProjectIdFor(record: TranscriptRecord) {
    return referenceDraftValueId(transcriptProjectDraftValue(record), 'project')
  }

  function transcriptTaskIdFor(record: TranscriptRecord) {
    return referenceDraftValueId(transcriptTaskDraftValue(record), 'task')
  }

  function projectParticipantIdsFor(projectKey: string, record?: ProjectRecord) {
    return referenceListDraftIds(draftField(projectKey, 'members', record?.members ?? []), 'person')
  }

  return {
    transcriptRecordForId: (id) => transcriptRecordForId(id, recordContext),
    transcriptProjectDraftValue, transcriptTaskDraftValue,
    transcriptProjectIdFor, transcriptTaskIdFor,
    projectParticipantIdsFor,
  }
}
