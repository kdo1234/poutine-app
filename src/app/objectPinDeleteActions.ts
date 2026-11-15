import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { KindRecords } from '../domain/workspaceObjects'
import type { makeObjectDeleteOps } from './objectDeleteOps'
import { type DeleteOutcome, type RemoveObjects } from './objectRemove'
import { singleDeleteLabel } from '../domain/deleteWording'
import { objectDisplayTitle } from '../domain/objectTitles'
import { objectArchiveMutation } from '../domain/archiveMutation'
import { objectFlagChangeLockReason } from '../domain/inboxProject'
import { vaultPathForObject } from '../domain/objectSchemas'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { logRuntimeError } from '../services/logger'
import { nowDate } from '../domain/dateKeys'

type ObjectDeleteOps = ReturnType<typeof makeObjectDeleteOps>

export interface ObjectPinDeleteActionsDeps {
  workspaceReady: boolean
  records: KindRecords
  resolveWorkspaceObject?: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  isWorkspaceObjectPersisted: (objectId: string | undefined) => boolean
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  publishLoadedWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject) => void
  removeObjects: RemoveObjects
  /** "Delete whole series" from one task: the series flow (one operation, one undo). */
  deleteSeries: (task: { id: string; recurrenceSourceId?: string; title: string }) => Promise<unknown>
  /** The promote rollback: objects created a moment ago, removed together with no check and no undo. */
  removeJustCreated: (kind: ObjectKind, ids: readonly string[]) => Promise<{ ok: boolean; error?: string }>
  objectDeleteOps: ObjectDeleteOps
  /** Ids under `id`, not including `id`. A throw archives this object only. */
  objectDescendantIds?: (kind: ObjectKind, id: string) => readonly string[]
  /** 0 archives this object. 1 archives the subtree. null archives nothing. */
  offerArchiveScope?: () => Promise<number | null>
}

export interface ObjectPinDeleteActions {
  objectDeleteAction: (kind: ObjectKind, id: string, fallback?: { saved?: boolean }) => { saved: boolean; onDelete: (() => void) | undefined }
  objectBulkDeleteAction: (targets: Array<{ kind: ObjectKind; id: string; title: string; saved?: boolean }>) => { saved: boolean; onDelete: (skipConfirm?: boolean) => void | Promise<void>; onDeleteSeries: () => void | Promise<void> }
  deleteObjectWithoutConfirm: (kind: ObjectKind, id: string) => Promise<DeleteOutcome>
  removeJustCreated: ObjectPinDeleteActionsDeps['removeJustCreated']
  /** The Undo of a Created notice and "Delete task too": the tasks as one set through the delete flow, no confirm; a blocked set shows the dialog. */
  undoTaskCreate: (taskIds: readonly string[]) => Promise<DeleteOutcome>
  setObjectPinned: (kind: ObjectKind, id: string, pinned: boolean) => void
  toggleObjectPinned: (kind: ObjectKind, id: string, fallback?: { pinned?: boolean }) => void
  objectPinAction: (kind: ObjectKind, id: string, fallback?: { pinned?: boolean; saved?: boolean }) => { pinned: boolean; saved: boolean; onToggle: () => void }
  setObjectArchived: (kind: ObjectKind, id: string, archived: boolean) => void
  toggleObjectArchived: (kind: ObjectKind, id: string, fallback?: { archived?: boolean }) => void
  objectArchiveAction: (kind: ObjectKind, id: string, fallback?: { archived?: boolean; saved?: boolean }) => { archived: boolean; saved: boolean; onToggle: () => void }
}

export function makeObjectPinDeleteActions(deps: ObjectPinDeleteActionsDeps): ObjectPinDeleteActions {
  /** An object not loaded yet: `onResolved` runs once it resolves; a failed or missing lookup does nothing. */
  async function withResolvedObject(kind: ObjectKind, id: string, onResolved: (object: WorkspaceObject) => void) {
    const pending = deps.resolveWorkspaceObject?.(kind, id)
    if (pending === undefined) return
    let object: WorkspaceObject | null
    try {
      object = await pending
    } catch (error) {
      logRuntimeError('vault.object_resolve_failed', error)
      return
    }
    if (object) onResolved(object)
  }

  function objectDeleteAction(kind: ObjectKind, id: string, fallback: { saved?: boolean } = {}) {
    const ops = deps.objectDeleteOps[kind]
    const record = ops.find(id)
    const saved = record ? deps.isWorkspaceObjectPersisted(record.id) : fallback.saved === true
    if (!record && !saved) return { saved: false, onDelete: undefined as (() => void) | undefined }
    return {
      saved,
      onDelete: () => {
        const loaded = ops.find(id)
        if (loaded) {
          void ops.remove(loaded)
          return
        }
        void withResolvedObject(kind, id, (object) => void ops.remove(object))
      },
    }
  }

  async function deleteObjectWithoutConfirm(kind: ObjectKind, id: string): Promise<DeleteOutcome> {
    const ops = deps.objectDeleteOps[kind]
    const record = ops.find(id)
    if (record) return ops.remove(record, { confirm: false })
    const object = await deps.resolveWorkspaceObject?.(kind, id)
    return object ? ops.remove(object, { confirm: false }) : 'cancelled'
  }

  async function undoTaskCreate(taskIds: readonly string[]): Promise<DeleteOutcome> {
    const targets = await Promise.all(taskIds.map(async (id) => {
      const task = await deps.resolveWorkspaceObject?.('task', id)
      return { kind: 'task' as const, id, title: task ? objectDisplayTitle('task', task) : id }
    }))
    const [only] = targets
    const label = only && targets.length === 1 ? singleDeleteLabel('task', only.title) : `${targets.length} tasks`
    return deps.removeObjects(targets, label, { confirm: false })
  }

  function objectBulkDeleteAction(targets: Array<{ kind: ObjectKind; id: string; title: string; saved?: boolean }>) {
    const saved = targets.every((target) => objectDeleteAction(target.kind, target.id, { saved: target.saved }).saved)
    return {
      saved,
      onDelete: async (skipConfirm = false) => {
        const [only] = targets
        if (!deps.workspaceReady || !saved || !only) return
        const label = targets.length === 1 ? singleDeleteLabel(only.kind, only.title) : `${targets.length} items`
        await deps.removeObjects(targets.map((target) => ({ kind: target.kind, id: target.id, title: target.title })), label, { confirm: !skipConfirm })
      },
      onDeleteSeries: async () => {
        const [only] = targets
        if (!deps.workspaceReady || !saved || targets.length !== 1 || !only) return
        const record = deps.objectDeleteOps[only.kind].find(only.id) ?? await deps.resolveWorkspaceObject?.(only.kind, only.id)
        const source = record && 'recurrenceSourceId' in record && typeof record.recurrenceSourceId === 'string' ? record.recurrenceSourceId : undefined
        await deps.deleteSeries({ id: only.id, recurrenceSourceId: source, title: only.title })
      },
    }
  }

  function objectForPinAction(kind: ObjectKind, id: string): WorkspaceObject | undefined {
    const list: readonly WorkspaceObject[] = deps.records[kind]
    return list.find((record) => record.id === id)
  }

  function applyObjectBooleanField(kind: ObjectKind, object: WorkspaceObject, field: 'pinned' | 'archived', value: boolean) {
    const saved = deps.isWorkspaceObjectPersisted(object.id)
    const stamped = {
      ...object,
      updatedAt: saved ? nowDate().toISOString() : object.updatedAt,
    }
    const updated = field === 'archived'
      ? objectArchiveMutation(kind, stamped, value)
      : { ...stamped, [field]: value }
    if (saved) {
      void deps.saveObjectMutation(saveObjectRequest(kind, updated, object, 'orchestrator', vaultPathForObject(kind, updated.id)))
      return
    }
    deps.publishLoadedWorkspaceObject(kind, updated)
  }

  function setObjectBooleanField(kind: ObjectKind, id: string, field: 'pinned' | 'archived', value: boolean) {
    if (!deps.workspaceReady) return
    if (objectFlagChangeLockReason({ id }, field, value)) return
    const loaded = objectForPinAction(kind, id)
    if (loaded) {
      applyObjectBooleanField(kind, loaded, field, value)
      return
    }
    void withResolvedObject(kind, id, (object) => applyObjectBooleanField(kind, object, field, value))
  }

  function setObjectPinned(kind: ObjectKind, id: string, pinned: boolean) {
    setObjectBooleanField(kind, id, 'pinned', pinned)
  }

  function toggleObjectPinned(kind: ObjectKind, id: string, fallback: { pinned?: boolean } = {}) {
    if (!deps.workspaceReady) return
    const object = objectForPinAction(kind, id)
    setObjectPinned(kind, id, !(object ? Boolean(object.pinned) : fallback.pinned === true))
  }

  function objectPinAction(kind: ObjectKind, id: string, fallback: { pinned?: boolean; saved?: boolean } = {}) {
    const object = objectForPinAction(kind, id)
    const saved = object ? deps.isWorkspaceObjectPersisted(object.id) : fallback.saved === true
    return {
      pinned: object ? Boolean(object.pinned) : fallback.pinned === true,
      saved,
      onToggle: () => toggleObjectPinned(kind, id, { pinned: object ? Boolean(object.pinned) : fallback.pinned }),
    }
  }

  function setObjectArchived(kind: ObjectKind, id: string, archived: boolean) {
    setObjectBooleanField(kind, id, 'archived', archived)
  }

  function toggleObjectArchived(kind: ObjectKind, id: string, fallback: { archived?: boolean } = {}) {
    if (!deps.workspaceReady) return
    const object = objectForPinAction(kind, id)
    const next = !(object ? Boolean(object.archived) : fallback.archived === true)
    // Inbox (and any other flag lock) is decided before a subtree lookup or a dialog.
    if (objectFlagChangeLockReason({ id }, 'archived', next)) return
    if (!next || !deps.objectDescendantIds) {
      setObjectArchived(kind, id, next)
      return
    }
    void archiveWithSubtree(kind, id)
  }

  async function archiveWithSubtree(kind: ObjectKind, id: string) {
    let descendants: readonly string[]
    try {
      descendants = deps.objectDescendantIds!(kind, id).filter((descendant) => descendant !== id)
    } catch {
      setObjectArchived(kind, id, true)
      return
    }
    if (descendants.length === 0 || !deps.offerArchiveScope) {
      setObjectArchived(kind, id, true)
      return
    }
    const choice = await deps.offerArchiveScope()
    if (choice == null) return
    setObjectArchived(kind, id, true)
    if (choice === 0) return
    for (const descendant of descendants) setObjectArchived(kind, descendant, true)
  }

  function objectArchiveAction(kind: ObjectKind, id: string, fallback: { archived?: boolean; saved?: boolean } = {}) {
    const object = objectForPinAction(kind, id)
    const saved = object ? deps.isWorkspaceObjectPersisted(object.id) : fallback.saved === true
    return {
      archived: object ? Boolean(object.archived) : fallback.archived === true,
      saved,
      onToggle: () => toggleObjectArchived(kind, id, { archived: object ? Boolean(object.archived) : fallback.archived }),
    }
  }

  return {
    objectDeleteAction, objectBulkDeleteAction, deleteObjectWithoutConfirm, removeJustCreated: deps.removeJustCreated, undoTaskCreate,
    setObjectPinned, toggleObjectPinned, objectPinAction,
    setObjectArchived, toggleObjectArchived, objectArchiveAction,
  }
}
