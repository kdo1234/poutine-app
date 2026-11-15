import type { KindRecords, RecordsById } from '../domain/workspaceObjects'
import type { TranscriptPanelHelpers } from './transcriptPanelHelpers'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import type { NoteRecord, ProjectRecord, TaskRecord } from '../domain/types'
import type { TaskEditorDraft } from './types'
import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import type { ObjectEditorState } from './types'

// Types, and draftFieldSnapshot, with no value imports: kindHooks, the orchestrators and objectStateHelpers both import these, so the kind hooks
// registry does not cycle back through objectStateHelpers.

/** The kinds whose panel reads its own record: their editor state and save take an id, every other kind's a record. */
export type IdArgKind = 'person' | 'project'
export type EditorStateArg<K extends ObjectKind> = K extends IdArgKind ? string : ObjectKindRecordMap[K]
export type RecordArgKind = Exclude<ObjectKind, IdArgKind>
/** What `panelArg` may read. Per-call: the draft readers are the panel's. */
export type PanelArgContext = {
  byId: RecordsById
  draftField: <T>(key: string, field: string, fallback: T) => T
  hasDraft: (key: string, field: string) => boolean
}
/** A panel's record, bound to its context. */
export type RecordForPanel = <K extends RecordArgKind>(kind: K, id: string) => ObjectKindRecordMap[K]
export type EditorStates = { readonly [K in ObjectKind]: (arg: EditorStateArg<K>) => ObjectEditorState }

export interface ObjectStateHelpersDeps {
  tasks: TaskRecord[]
  notes: NoteRecord[]
  records: KindRecords
  /** The render-time view the editor states read through (labels, ids, parent checks, name availability). */
  readModelView?: ReadModelView | null
  /** The primary vault's reader: next-sequence and order-context lookups at save / create / drop time
   *  fetch through it (see objectSequenceReadModel.ts). */
  readModel?: ReadModelReader | null
  objectFieldDrafts: Record<string, Record<string, unknown>>
  draftField: <T>(key: string, field: string, fallback: T) => T
  taskEditorDraft: (task: TaskRecord) => TaskEditorDraft
  projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]
  /** The transcript panel's project/task draft values over a view (transcriptPanelHelpers.transcriptHelpersFor). */
  transcriptDraftValuesFor: (view: ReadModelView | null | undefined, draftField?: DraftFieldReader) => Pick<TranscriptPanelHelpers, 'transcriptProjectDraftValue' | 'transcriptTaskDraftValue'>
}

/** Reads one draft field (`fallback` when the field has no draft). */
export type DraftFieldReader = <T>(key: string, field: string, fallback: T) => T

const noDraft = Symbol('noDraft')

/**
 * The drafts as `read` answers them now, frozen: each field is read once (on first ask) and
 * answers the same afterwards. An event-time computation re-runs over a resolved view
 * (`resolveReadModelView`) after its reads arrive; a closing panel discards its drafts in
 * the meantime, so every pass reads the drafts the event saw, never what is left later.
 */
export function draftFieldSnapshot(read: (key: string, field: string, fallback: unknown) => unknown): DraftFieldReader {
  const seen = new Map<string, unknown>()
  return <T,>(key: string, field: string, fallback: T): T => {
    const id = `${key}\u0000${field}`
    if (!seen.has(id)) seen.set(id, read(key, field, noDraft))
    const value = seen.get(id)
    return (value === noDraft ? fallback : value) as T
  }
}

/** Every kind's editor state (dirty / valid), as computed over one read-model view. */
export interface ObjectEditorStates {
  editorStates: EditorStates
}

/**
 * The editor states over a given view. Render reads them over its tracked view (the sync
 * `ObjectStateHelpers` fields); an event (a save, a merge) computes them inside
 * `resolveReadModelView(reader, (view) => editorStatesFor(view)…)` so every reference,
 * parent check and name check it asks is answered (READ-7, READ-2).
 */
export type EditorStatesFor = (view: ReadModelView | null | undefined, draftField?: DraftFieldReader) => ObjectEditorStates
