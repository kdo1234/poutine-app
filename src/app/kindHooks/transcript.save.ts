import type { EditorStates } from '../objectStateHelperDeps'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import type { KindSaveHooks } from './kindSaveHooks'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { EditorStatesFor } from '../objectStateHelperDeps'
import { transcriptNotLoadedMessage } from '../transcriptPanelHelpers'

export type TranscriptSaveHookContext = {
  readModel: ReadModelReader
  draftField: (key: string, field: string, fallback: unknown) => unknown
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'transcript'> }
  /** Whether the vault holds the object's file. */
  isWorkspaceObjectPersisted: (id: string) => boolean
}

export const transcriptSaveHooks = {
  isValid: (record, ctx) => {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.transcript(record).valid)
  },
  // An empty segment map from a call is no map: the record's stands, and an empty one stays out of the file.
  prepareSave: (saved, { record }) => {
    if (saved.speechSegments && Object.keys(saved.speechSegments).length > 0) return saved
    const { speechSegments: _empty, ...rest } = saved
    return record.speechSegments ? { ...rest, speechSegments: record.speechSegments } : rest
  },
  // A transcript the vault holds but this window never loaded is a placeholder here (STORE-4).
  refuseWrite: (saved, existing, ctx) => (!existing && ctx.isWorkspaceObjectPersisted(saved.id) ? new Error(transcriptNotLoadedMessage) : undefined),
} satisfies KindSaveHooks<'transcript', TranscriptSaveHookContext>
