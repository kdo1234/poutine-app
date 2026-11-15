import type { EditorStates } from '../objectStateHelperDeps'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import type { KindSaveHooks } from './kindSaveHooks'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { EditorStatesFor } from '../objectStateHelperDeps'
import type { PendingTargetStore } from '../pendingReferenceTargets'

export type NoteSaveHookContext = {
  readModel: ReadModelReader
  draftField: (key: string, field: string, fallback: unknown) => unknown
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'note'> }
  nextNoteSequenceForTask: (taskId: string, excludedNoteId?: string) => number | Promise<number>
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
}

export const noteSaveHooks = {
  isValid: (note, ctx) => {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.note(note).valid)
  },
  prepareSave: (saved, { existing, record }, ctx) => {
    const known = existing?.sequence ?? record.sequence
    if (known !== undefined) return { ...saved, sequence: known }
    if (!saved.taskId) return { ...saved, sequence: 0 }
    return (async () => ({ ...saved, sequence: await ctx.nextNoteSequenceForTask(saved.taskId as string, saved.id) }))()
  },
  afterPersist: (saved, ctx) => {
    const target = ctx.pendingSingleReferenceTargets.take([`note:${saved.id}`])
    if (target && target.refKind === 'note') ctx.patchDrafts(target.recordId, { [target.draftFieldName]: saved.id })
  },
} satisfies KindSaveHooks<'note', NoteSaveHookContext>
