import type { EditorStates } from '../objectStateHelperDeps'
import { deepEqual } from '../../domain/deepEqual'
import { userFacingError } from '../../domain/errorText/errorCore'
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { noteRecordWithPaperRowSource, paperRowWithSyncedObjectFields, taskRecordWithPaperRowSource } from '../../domain/paperSourceLinks'
import type { NoteRecord, ObjectKind, PaperRecord, TaskRecord, WorkspaceObject } from '../../domain/types'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { saveManySaveMutation, type ObjectMutationReport, type SaveManyRequest } from '../objectMutationCoordinator'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import type { KindSaveHooks } from './kindSaveHooks'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { EditorStatesFor } from '../objectStateHelperDeps'

export type PaperSaveHookContext = {
  readModel: ReadModelReader
  draftField: (key: string, field: string, fallback: unknown) => unknown
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'paper'> }
  /** Fresh read of the rows' linked tasks and notes, one load of the full files (READ-3). */
  loadObjects: (requests: readonly { kind: ObjectKind; id: string }[]) => Promise<Array<WorkspaceObject | null>>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
}

/** Backlink updates for the tasks and notes the paper's rows link, read fresh for this save. */
async function linkedRowMutations(loadObjects: PaperSaveHookContext['loadObjects'], previous: PaperRecord | undefined, page: PaperRecord): Promise<SaveManyRequest['mutations']> {
  const previousRows = new Map((previous?.rows ?? []).map((row) => [row.rowId, row]))
  const now = page.updatedAt
  const linked = page.rows.filter((row) => row.objectId)
  if (linked.length === 0) return []
  const mutations: SaveManyRequest['mutations'] = []
  const loaded = await loadObjects(linked.map((row) => ({ kind: row.type, id: row.objectId as string })))
  for (const [index, row] of linked.entries()) {
    const rowChanged = !deepEqual(previousRows.get(row.rowId), row)
    const existing = loaded[index]
    if (!existing) continue
    if (row.type === 'task') {
      const existingTask = existing as TaskRecord
      const missingBacklink = existingTask.sourcePaperId !== page.id || existingTask.sourcePaperRowId !== row.rowId
      if (!rowChanged && !missingBacklink) continue
      const updated = taskRecordWithPaperRowSource(existingTask, page, row, now)
      if (deepEqual(existingTask, updated)) continue
      mutations.push(saveManySaveMutation('task', updated, existingTask, vaultPathForObject('task', updated.id)))
    } else {
      const existingNote = existing as NoteRecord
      const missingBacklink = existingNote.sourcePaperId !== page.id || existingNote.sourcePaperRowId !== row.rowId
      if (!rowChanged && !missingBacklink) continue
      const updated = noteRecordWithPaperRowSource(existingNote, page, row, now)
      if (deepEqual(existingNote, updated)) continue
      mutations.push(saveManySaveMutation('note', updated, existingNote, vaultPathForObject('note', updated.id)))
    }
  }
  return mutations
}

export const paperSaveHooks = {
  isValid: (record, ctx) => {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.paper(record).valid).catch(() => false) // best-effort: a failed validity read refuses the save; nothing is written and the draft stays in the panel
  },
  // A grid paper leaves the key out of the file (the generated type still lists `layout` as always there); a linked row's text follows its object.
  prepareSave: (saved) => {
    const { layout, ...rest } = saved
    return {
      ...rest,
      ...(layout === 'freeform' ? { layout } : {}),
      rows: saved.rows.map((row) => row.objectId ? paperRowWithSyncedObjectFields(row) : row),
    } as PaperRecord
  },
  companionWrites: async (saved, existing, ctx) => ({ mutations: await linkedRowMutations(ctx.loadObjects, existing, saved), saveMany: ctx.saveManyObjectMutations }),
  saveErrorEntry: (path, error) => appErrorDetailEntry(path, userFacingError(error, { action: 'save the paper' })),
} satisfies KindSaveHooks<'paper', PaperSaveHookContext>
