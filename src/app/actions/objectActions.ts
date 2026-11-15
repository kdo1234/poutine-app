import type { ObjectKind } from '../../domain/types'
import { isObjectKind } from '../../domain/objectKindConfig'
import type { ObjectReferenceKind } from '../../domain/objectReferences'
import type { ObjectReferenceOpenRequest } from '../appActions'
import type { DeleteOutcome } from '../objectRemove'
import type { WorkspaceOpenMode } from '../types'
import type { CreateAnyKind, CreateOptions } from '../kindHooks/kindCreators'
import { actionNotApplicable, type ActionBinding, type ActionId, type ActionRegistry, type ActionTarget } from './actionRegistry'

/** An object target: the object's id, its vault, and its kind (the kind picks the owner's per-kind ops). APP-2. */
export function objectActionTarget(kind: ObjectKind, objectId: string, vaultId: string): ActionTarget {
  return { kind: 'object', objectId, vaultId, objectKind: kind }
}

/** The open modes `object.open` carries beyond its target: the pane mode, the "Show in note" line, and the kind of a day or chat (not an ObjectKind, so not on the target). */
interface ObjectOpenArgs {
  mode?: WorkspaceOpenMode
  highlightLine?: number
  referenceKind?: ObjectReferenceKind
}

export interface ObjectActionHandlers {
  /** `object.open`: opens the target object (args: `ObjectOpenArgs`). A reference of no known kind has no `kind`. */
  open: (reference: { kind?: ObjectReferenceKind; id: string; vaultId?: string; mode?: WorkspaceOpenMode; highlightLine?: number }) => void
  /** `object.delete`: the row/menu delete with its confirm and undo; null when the object is neither loaded nor saved. */
  deleteBinding: (kind: ObjectKind, id: string) => ActionBinding | null
  /** `object.delete-now`: the delete flow without a confirm dialog; the outcome is the run's value. */
  deleteNow: (kind: ObjectKind, id: string) => Promise<DeleteOutcome>
  /** `object.undo-delete`: restores the last deleted set from its recorded entry. */
  undoDelete: () => Promise<void>
  /** `object.task-done`: marks the target task done (the task owner's handler; callers name a task target). */
  markTaskDone: (id: string) => Promise<void>
}

/** Registers the one owner of every `object.*` id (UI-2). Each acts on its target's object only (APP-2). */
export function registerObjectActions(actions: ActionRegistry, handlers: ObjectActionHandlers): void {
  const objectOf = (target: ActionTarget) => target.kind === 'object' && target.objectKind ? { kind: target.objectKind, id: target.objectId, vaultId: target.vaultId } : undefined
  actions.register('object.open', (target, args) => {
    if (target.kind !== 'object') return actionNotApplicable
    const { mode, highlightLine, referenceKind } = (args ?? {}) as ObjectOpenArgs
    handlers.open({
      id: target.objectId,
      ...(target.objectKind ?? referenceKind ? { kind: target.objectKind ?? referenceKind } : {}),
      ...(target.vaultId ? { vaultId: target.vaultId } : {}),
      ...(mode ? { mode } : {}),
      ...(highlightLine !== undefined ? { highlightLine } : {}),
    })
  })
  actions.registerBinding('object.delete', (target) => {
    const object = objectOf(target)
    return object ? handlers.deleteBinding(object.kind, object.id) : null
  })
  actions.register('object.delete-now', async (target) => {
    const object = objectOf(target)
    if (!object) return actionNotApplicable
    return { value: await handlers.deleteNow(object.kind, object.id) }
  })
  actions.register('object.undo-delete', () => handlers.undoDelete())
  actions.register('object.task-done', async (target) => {
    if (target.kind !== 'object') return actionNotApplicable
    await handlers.markTaskDone(target.objectId)
  })
}

/** Runs an object action on the named object. A failure notifies once and never rejects (UI-4); the result is the action's outcome. */
export function runObjectAction(actions: ActionRegistry, id: Extract<ActionId, `object.${string}`>, target: ActionTarget, args?: unknown) {
  return actions.run(id, target, args)
}

/** The delete outcome of an `object.delete-now` run; a failed run deleted nothing and already notified, so it reads as `cancelled`. */
export async function deleteObjectNow(actions: ActionRegistry, kind: ObjectKind, id: string, vaultId: string): Promise<DeleteOutcome> {
  const outcome = await actions.run('object.delete-now', objectActionTarget(kind, id, vaultId))
  return outcome.status === 'ran' ? outcome.value as DeleteOutcome : 'cancelled'
}

/**
 * Opens an object reference (a panel link, list row, search result or chat reference) through `object.open`.
 * A reference with no `vaultId` opens in the window's own vault (the target's vault is then empty). A failure notifies once (UI-4).
 */
export function openObjectAction(actions: ActionRegistry, reference: ObjectReferenceOpenRequest, mode?: WorkspaceOpenMode): void {
  const request = typeof reference === 'string' ? { id: reference } : reference
  const openMode = request.mode ?? mode
  const objectKind = request.kind && isObjectKind(request.kind) ? request.kind : undefined
  const target: ActionTarget = { kind: 'object', objectId: request.id, vaultId: request.vaultId ?? '', ...(objectKind ? { objectKind } : {}) }
  const args: ObjectOpenArgs = {
    ...(openMode ? { mode: openMode } : {}),
    ...(request.highlightLine !== undefined ? { highlightLine: request.highlightLine } : {}),
    ...(request.kind && !objectKind ? { referenceKind: request.kind } : {}),
  }
  void actions.run('object.open', target, args)
}

/** Registers the one owner of `object.create` (UI-2): `create` makes a new object of the kind the call names, with the options it carries. */
export function registerObjectCreateAction(actions: ActionRegistry, create: CreateAnyKind): void {
  actions.register('object.create', async (_target, args) => {
    const { kind, options } = args as { kind: ObjectKind; options?: CreateOptions<ObjectKind> }
    await create(kind, options)
  })
}

/** Creates a new object of `kind` through `object.create` (the New task, New note and New transcript buttons). A failure notifies once (UI-4). */
export function createObjectAction<K extends ObjectKind>(actions: ActionRegistry, kind: K, options?: CreateOptions<K>): Promise<unknown> {
  return actions.run('object.create', { kind: 'none' }, { kind, options })
}
