import { joinVaultPath } from '../domain/vaultPathIdentity'
import { isObjectKind } from '../domain/objectKindConfig'
import { applyScopedVaultReindex, type ScopedVaultReindexDeps } from '../services/scopedVaultReindex'
import { forgetObjectBase } from '../services/vaultObjectBaseRevisions'
import type { ObjectKind } from '../domain/types'
import { appDeleteOperationPorts } from './deleteOperationPorts'
import { runDeleteSet, type DeleteOperationRunnerDeps, type RunDeleteSet } from './deleteOperationRunner'
import type { DeleteOperationEntry, DeleteOperationPorts } from './objectDeleteOperation'
import type { RemoveJustCreatedDeps } from './objectRemove'

/** The reindex port: one scoped reindex of the moved paths (deleted, or back in place after an undo). */
function appDeleteReindex(scopedDeps: () => ScopedVaultReindexDeps): DeleteOperationPorts['reindex'] {
  return async (paths, change) => {
    const deps = scopedDeps()
    await applyScopedVaultReindex(deps, paths.map((path) => ({ path, status: change === 'deleted' ? 'D' : 'M' })))
    for (const path of paths) forgetObjectBase(joinVaultPath(deps.root, path))
  }
}

export type AppDeleteRunnerInput = {
  vaultPath: string
  scopedReindexDeps: () => ScopedVaultReindexDeps
  /** The object leaves the window's state and an open editor can't save it back; `endObjectDelete` settles it. */
  beginObjectDelete: (id: string) => void
  endObjectDelete: (id: string, landed: boolean) => void
  /** Draft, selection and panel of one deleted object. */
  afterObjectDelete: (kind: ObjectKind, id: string) => void
  recordEntry: (entry: DeleteOperationEntry) => void
  showFailed: (message: string) => void
}

/** The ports the window's delete operations and their undo run on. */
export function appDeletePorts(input: Pick<AppDeleteRunnerInput, 'vaultPath' | 'scopedReindexDeps'>): DeleteOperationPorts {
  return appDeleteOperationPorts(input.vaultPath, appDeleteReindex(input.scopedReindexDeps))
}

/** How a delete marks this window's state: before the batch, when it fails, and when it lands. Chats have no window state to mark: their editors and lists follow `noteChatDeleted`. */
function appDeleteMarking(input: AppDeleteRunnerInput): Pick<DeleteOperationRunnerDeps, 'markDeleting' | 'unmarkDeleting' | 'afterDelete'> {
  return {
    markDeleting: (target) => { if (isObjectKind(target.kind)) input.beginObjectDelete(target.id) },
    unmarkDeleting: (target) => { if (isObjectKind(target.kind)) input.endObjectDelete(target.id, false) },
    afterDelete: (target) => {
      if (!isObjectKind(target.kind)) return
      input.endObjectDelete(target.id, true)
      input.afterObjectDelete(target.kind, target.id)
    },
  }
}

/** The promote rollback's deps on this window: the same ports and marking as a delete, no undo entry. */
export function appRemoveJustCreatedDeps(input: AppDeleteRunnerInput): RemoveJustCreatedDeps {
  return { ports: appDeletePorts(input), ...appDeleteMarking(input) }
}

/** `runDeleteSet` on this window's deps. */
export function appRunDeleteSet(input: AppDeleteRunnerInput): RunDeleteSet {
  const deps: DeleteOperationRunnerDeps = {
    vaultPath: input.vaultPath,
    ports: appDeletePorts(input),
    ...appDeleteMarking(input),
    recordEntry: input.recordEntry,
    showFailed: input.showFailed,
  }
  return (title, set, options) => runDeleteSet(deps, title, set, options)
}
