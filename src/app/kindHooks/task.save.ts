import type { EditorStates } from '../objectStateHelperDeps'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { applyObjectSaveTransforms } from '../../domain/ruleAdapters'
import { normalizeTaskStatusBeforeCheck } from '../../domain/taskRecord'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import type { ReadModelReader } from '../../services/readModel/client/types'
import { cloneSourcePath, forgetCloneSource } from '../cloneSources'
import { draftFieldSnapshot, type EditorStatesFor } from '../objectStateHelperDeps'
import type { KindSaveHooks } from './kindSaveHooks'
import type { PendingTargetStore } from '../pendingReferenceTargets'
import { localDateKey } from '../uiText'

export type TaskSaveHookContext = {
  sessionVaultId: string
  readModel: ReadModelReader
  draftField: (key: string, field: string, fallback: unknown) => unknown
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'task'> }
  vaultSettings: { currentUserId?: string }
  nextTaskSequenceForContext: (context: { kind: 'project' | 'parentTask'; id: string }, excludedTaskId?: string) => number | Promise<number>
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  patchDraft: (key: string, field: string, value: unknown) => void
}

export const taskSaveHooks = {
  // Validity (parent cycles, unpicked reference text), answered through the client.
  isValid: (task, ctx) => {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.task(task).valid)
  },
  prepareSave: async (assembled, { existing }, ctx) => {
    const transformed = normalizeTaskStatusBeforeCheck(applyObjectSaveTransforms('task', assembled, { today: localDateKey(), currentUserId: ctx.vaultSettings.currentUserId ?? '' }))
    const sequenceContext = transformed.parentTaskId
      ? { kind: 'parentTask' as const, id: transformed.parentTaskId }
      : transformed.projectId
        ? { kind: 'project' as const, id: transformed.projectId }
        : null
    return {
      ...transformed,
      sequence: existing?.sequence ?? transformed.sequence ?? (sequenceContext ? await ctx.nextTaskSequenceForContext(sequenceContext, transformed.id) : 0),
    }
  },
  requestExtras: (saved, existing, ctx) => {
    const unknownFromPath = existing ? undefined : cloneSourcePath(ctx.sessionVaultId, saved.id)
    return unknownFromPath ? { unknownFromPath } : {}
  },
  afterPersist: (saved, ctx) => {
    forgetCloneSource(ctx.sessionVaultId, saved.id)
    const target = ctx.pendingSingleReferenceTargets.take([`task:${saved.id}`])
    if (target) ctx.patchDraft(target.recordId, target.draftFieldName, saved.id)
  },
} satisfies KindSaveHooks<'task', TaskSaveHookContext>
