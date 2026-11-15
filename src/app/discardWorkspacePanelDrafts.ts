import { logRuntimeError } from '../services/logger'
import { forgetOpenedDraft } from './openedDrafts'
import type { Dispatch, SetStateAction } from 'react'
import type { PeopleFieldTarget, PendingSingleReferenceTarget } from '../components/panelComposition'
import type { PendingTargetStore } from './pendingReferenceTargets'
import type { ObjectKind } from '../domain/types'
import { withoutRecordKey } from './appHelpers'
import type { WorkspacePanel } from './types'
import { objectPanelObjectId } from '../platform/objectPanelIdentity'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { discardDraftCreatedFiles, forgetDraftCreatedFiles } from './noteDraftAssets'

type DraftEditStateDeps = Pick<DiscardWorkspacePanelDraftsDeps, 'clearDraft' | 'discardObjectEditState'>

// Loose interface to accept the various setter / clearer signatures used in AppShell.
export interface DiscardWorkspacePanelDraftsDeps {
  setPanelFindState: Dispatch<SetStateAction<Record<string, { open: boolean; query: string }>>>
  clearDraft: (id: string) => void
  clearDraftField: (id: string, field: string) => void
  setPendingReference?: Dispatch<SetStateAction<unknown>>
  /** Pending targets keyed by panel id (APP-2): a closed panel's own entries are dropped. */
  pendingPeopleArrayPersonTargets: PendingTargetStore<PeopleFieldTarget>
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  discardObjectEditState: (keys: string[]) => void
  setExpandedTextareas: Dispatch<SetStateAction<Record<string, boolean>>>
  relatedFilters: { set: (panelKind: ObjectKind, relKind: ObjectKind, updater: (current: Record<string, string>) => Record<string, string>) => void }
  isWorkspaceObjectPersisted: (id: string) => boolean
  discardUnsavedWorkspaceObject: (kind: ObjectKind, id: string) => void
}

export function objectEditStateKey(kind: ObjectKind, id: string) {
  return `${kind}:${id}`
}

function discardObjectDraftAndEditState(kind: ObjectKind, id: string, deps: DraftEditStateDeps) {
  deps.clearDraft(id)
  deps.discardObjectEditState([objectEditStateKey(kind, id)])
}

export interface DiscardWorkspacePanelDraftsOptions {
  preservePendingTargetsForPanelIds?: ReadonlySet<string>
}

export function discardWorkspacePanelDrafts(panels: WorkspacePanel[], deps: DiscardWorkspacePanelDraftsDeps, options: DiscardWorkspacePanelDraftsOptions = {}): void {
  const {
    setPanelFindState, setPendingReference, pendingPeopleArrayPersonTargets, pendingSingleReferenceTargets,
    setExpandedTextareas, relatedFilters, isWorkspaceObjectPersisted, discardUnsavedWorkspaceObject,
  } = deps
  for (const panel of panels) {
    setPanelFindState((current) => withoutRecordKey(current, panel.id))
    const objectId = objectPanelObjectId(panel)
    if (objectId === null) continue
    // A closed panel's pending targets go with it: the one waiting on it (it
    // was opened by an "Add …"), unless the panel is only being re-keyed, and
    // every target it requested for its own fields. Other panels' stay.
    const preservePendingTargets = options.preservePendingTargetsForPanelIds?.has(panel.id) === true
    if (!preservePendingTargets) {
      pendingSingleReferenceTargets.discard(panel.id, (target) => target.recordId === objectId)
      pendingPeopleArrayPersonTargets.discard(panel.id, (target) => peopleFieldTargetRecordId(target) === objectId)
    }
    if (!isObjectKind(panel.type)) continue
    const kind = panel.type
    // Every kind's drafts are keyed by object id, its edit state by `kind:id` (APP-2).
    discardObjectDraftAndEditState(kind, objectId, deps)
    forgetOpenedDraft(objectId)
    // The panel's expanded text areas (`kind:id:field`) and related-list filters (its schema's related sections).
    const textareaPrefix = `${kind}:${objectId}:`
    setExpandedTextareas((current: Record<string, boolean>) => withoutRecordKeysWithPrefix(current, textareaPrefix))
    for (const section of objectKindRelatedSections(kind)) {
      relatedFilters.set(kind, section.relatedKind, (current: Record<string, string>) => withoutRecordKey(current, objectId))
    }
    // A task's pending "add reference" waits on its task panel (TaskObjectPanel): it names the task's id.
    setPendingReference?.((current: unknown) => (current as { taskId?: string } | null)?.taskId === objectId ? null : current)
    // A new object the panel never saved goes with it.
    if (!isWorkspaceObjectPersisted(objectId)) {
      discardUnsavedWorkspaceObject(kind, objectId)
      // The files its editing session created (a note's pasted images, a clone's copies) go with
      // it, once the object's file is known to be absent (noteDraftAssets.ts; fail-closed).
      void discardDraftCreatedFiles(objectId).catch((error) => logRuntimeError('draft.files_discard_failed', error))
    } else {
      // A saved object owns the files its session created.
      forgetDraftCreatedFiles(objectId)
    }
  }
}

function withoutRecordKeysWithPrefix<T>(record: Record<string, T>, prefix: string): Record<string, T> {
  const keys = Object.keys(record).filter((key) => key.startsWith(prefix))
  if (!keys.length) return record
  const next = { ...record }
  for (const key of keys) Reflect.deleteProperty(next, key)
  return next
}

function peopleFieldTargetRecordId(target: PeopleFieldTarget) {
  return target.recordId
}
