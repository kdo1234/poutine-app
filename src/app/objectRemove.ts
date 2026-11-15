import { objectAssetRelativeDirs } from '../domain/objectAssetPaths'
import { vaultPathForObject } from '../domain/objectSchemas'
import { deleteDialogLabel } from '../domain/deleteWording'
import type { ObjectKind } from '../domain/types'
import type { DeleteTarget } from './deleteGate'
import { runDeleteFlow, type DeleteFlowDeps, type DeleteOutcome } from './deleteFlow'
import { removeWithoutUndo, type DeleteOperationPorts } from './objectDeleteOperation'

export type { DeleteOutcome } from './deleteFlow'

export type ObjectRemoveDeps = DeleteFlowDeps & {
  workspaceReady: () => boolean
  /**
   * Before the one-target delete the user must confirm: the kind's `planDelete` hook, if it has
   * one. `'handled'`: the hook did everything (or the user cancelled), so nothing more is deleted here.
   */
  planDelete?: (target: RemoveTarget) => Promise<'proceed' | 'handled'>
}

export type RemoveTarget = DeleteTarget & { kind: ObjectKind; title: string }

/** The one wording of a chat's delete dialog: `chat "Title"`. `title` is the chat's shown title (`chatTabTitleText`). */
export function singleChatDeleteLabel(title: string): string {
  return deleteDialogLabel('chat', title)
}

/** `removeObjects` bound to its deps. */
export type RemoveObjects = (targets: readonly RemoveTarget[], label: string, options?: { confirm?: boolean }) => Promise<DeleteOutcome>

/** The one delete of objects: the one delete flow over objects. `confirm: false`: a caller already asked. */
export async function removeObjects(deps: ObjectRemoveDeps, targets: readonly RemoveTarget[], label: string, options: { confirm?: boolean } = {}): Promise<DeleteOutcome> {
  if (!deps.workspaceReady() || targets.length === 0) return 'cancelled'
  const [only] = targets
  // A bulk delete (or a caller that already asked) doesn't plan: its selection is its set.
  if (only && targets.length === 1 && options.confirm !== false && deps.planDelete && await deps.planDelete(only) === 'handled') return 'cancelled'
  return runDeleteFlow(deps, targets, label, options)
}

export type RemoveJustCreatedDeps = {
  ports: Pick<DeleteOperationPorts, 'batch' | 'reindex'>
  markDeleting: (target: DeleteTarget) => void
  unmarkDeleting: (target: DeleteTarget) => void
  afterDelete: (target: DeleteTarget) => void
}

/**
 * The promote rollback: removes objects created a moment ago, with no check and no undo (nothing
 * links to them yet), in one batch.
 */
export async function removeJustCreated(deps: RemoveJustCreatedDeps, kind: ObjectKind, ids: readonly string[]): Promise<{ ok: boolean; error?: string }> {
  if (ids.length === 0) return { ok: true }
  const targets = ids.map((id) => ({ kind, id }))
  for (const target of targets) deps.markDeleting(target)
  const result = await removeWithoutUndo(deps.ports, ids.map((id) => ({ files: [vaultPathForObject(kind, id)], assets: objectAssetRelativeDirs(kind, id) })))
  for (const target of targets) {
    if (result.ok) deps.afterDelete(target)
    else deps.unmarkDeleting(target)
  }
  return result
}
