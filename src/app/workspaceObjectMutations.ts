import { deepEqual } from '../domain/deepEqual'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { VaultObjectMutationResult } from '../services/vaultMutationTypes'
import type { VaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import type { SaveObjectOptions } from '../services/vaultSaveBoundary'
import { vaultWriteErrorEntry, type ShowAppError, appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import type { ObjectRepository } from '../services/objectRepository'
import {
  clearLocalObjectDeleteHint,
  clearLocalObjectWriteHint,
  markLocalObjectDeleteConfirmed,
  markLocalObjectDeleteStarted,
  bindVaultDeletedLocally,
  bindVaultMergeHints,
  objectRemovedElsewhere,
  objectRemovedElsewhereMessage,
  markObjectDeletedHere,
  markLocalObjectWriteConfirmed,
  markLocalObjectWriteStarted,
  objectDeletedLocally,
  type LocalObjectMergeHints,
} from '../services/localObjectMergeHints'
import { vaultPathForObject } from '../domain/objectSchemas'
import { objectKindForId } from '../domain/objectKindConfig'
import { assertCanonicalWorkspaceObject } from '../domain/canonicalWorkspaceObject'
import {
  clearSavedDraftFieldsRefIfUnchanged,
  createDraftSaveGenerationTracker,
  type DraftSaveToken,
} from './draftSaveConcurrency'
import { resolveAppErrorOperation } from './appNoticeStore'
import { finishFieldUndoSession } from './fieldUndoSession'
import { isTransientDraftField } from './workspacePanelDraft'
import { cleanupDraftKeysFromSaveFields, saveFieldsOfKind } from '../domain/kindDraftFields'
import { fieldClearsMatchingDraft } from '../domain/kindData'
import { nowMs } from '../domain/dateKeys'

export interface WorkspaceObjectMutationsDeps {
  vaultPath: string
  /** The vault these mutations write (multi-vault: its deleted-here marks are its own). */
  vaultId?: string
  vaultWriteCoordinator: VaultWriteCoordinator
  setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>>
  setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>>
  workspaceObjectsRef: MutableRefObject<readonly WorkspaceObject[]>
  persistedObjectIdsRef: MutableRefObject<ReadonlySet<string>>
  showAppError: ShowAppError
  setObjectFieldDrafts: Dispatch<SetStateAction<Record<string, Record<string, unknown>>>>
  objectFieldDraftsRef: MutableRefObject<Record<string, Record<string, unknown>>>
  /** `getObject` reads an object the window never loaded (a delete's undo entry). */
  objectRepository?: Pick<ObjectRepository, 'cacheObject' | 'invalidate'> & Partial<Pick<ObjectRepository, 'getObject' | 'peekObject'>>
  localObjectMergeHintsRef: MutableRefObject<LocalObjectMergeHints>
}

export interface WorkspaceObjectMutations {
  upsertWorkspaceObject: (object: WorkspaceObject) => void
  /** Publish objects already written to disk (a bulk import) with one state
   *  update, one persisted-id update, and one scoped reindex of their files. */
  markWorkspaceObjectPersisted: (objectId: string) => void
  persistWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject, errorPath?: string, options?: SaveObjectOptions) => Promise<void>
  persistWorkspaceObjectMutation: (kind: ObjectKind, object: WorkspaceObject, errorPath?: string, options?: SaveObjectOptions) => Promise<VaultObjectMutationResult>
  removeWorkspaceObjectFromState: (objectId: string) => WorkspaceObject | undefined
  /** A delete operation is about to move this object's files (see `endObjectDelete`). */
  beginObjectDelete: (objectId: string) => void
  endObjectDelete: (objectId: string, landed: boolean) => void
}

export function makeWorkspaceObjectMutations(deps: WorkspaceObjectMutationsDeps): WorkspaceObjectMutations {
  const {
    vaultPath, vaultId = '', vaultWriteCoordinator,
    setWorkspaceObjects, setPersistedObjectIds, workspaceObjectsRef, persistedObjectIdsRef, showAppError,
    setObjectFieldDrafts, objectFieldDraftsRef,
    objectRepository, localObjectMergeHintsRef,
  } = deps
  if (vaultId) {
    bindVaultDeletedLocally(vaultId, (objectId) => objectDeletedLocally(localObjectMergeHintsRef.current, objectId, vaultId))
    bindVaultMergeHints(vaultId, () => localObjectMergeHintsRef.current)
  }

  function upsertWorkspaceObject(object: WorkspaceObject) {
    const kind = objectKindForId(object.id)
    if (kind) objectRepository?.cacheObject(kind, object)
    setWorkspaceObjects((current) => {
      const next = current.some((item) => item.id === object.id)
        ? current.map((item) => item.id === object.id ? object : item)
        : [...current, object]
      workspaceObjectsRef.current = next
      return next
    })
    // In-app state only. The device index takes the object's rows from its file when the
    // write succeeds (the vault's write queue reports it) — so a crash, a failed save or a
    // conflict never leaves index rows that no file backs (STORE-2).
  }

  function markWorkspaceObjectPersisted(objectId: string) {
    setPersistedObjectIds((current) => {
      if (current.has(objectId)) return current
      const next = new Set([...current, objectId])
      persistedObjectIdsRef.current = next
      return next
    })
  }

  const draftSaveGenerations = createDraftSaveGenerationTracker()

  function persistWorkspaceObjectMutation(kind: ObjectKind, object: WorkspaceObject, errorPath = vaultPathForObject(kind, object.id), options?: SaveObjectOptions) {
    assertCanonicalWorkspaceObject(kind, object)
    const draftSaveToken = draftSaveGenerations.beginSave(object.id, objectFieldDraftsRef.current, {
      shouldTrackField: isDraftFieldEligibleForSaveCleanup,
      shouldTrackEntry: (field, value) => draftFieldMatchesSavedObject(kind, object, field, value),
    })
    // An object the vault is not known to hold (not persisted, no save of it in flight)
    // is created, never written over a file: when the read model lost objects, a panel
    // that took its object for new would otherwise overwrite the real file with a blank one.
    const knownInVault = persistedObjectIdsRef.current.has(object.id) || localObjectMergeHintsRef.current.writes.has(object.id)
    // A patch over disk (`fromDisk`) derives the file from what is on disk, so it never
    // writes blind over a file: it creates or updates whichever is there.
    const createOnly = !options?.fromDisk && (options?.createOnly || !knownInVault)
    // FR6/FR7: a file a sync or another app removed (or renamed away) is never recreated by a
    // save; the panel shows it as removed and only its Restore clears this.
    if (createOnly && objectRemovedElsewhere(localObjectMergeHintsRef.current, object.id)) {
      const refusal = new Error(objectRemovedElsewhereMessage)
      if (errorPath) showAppError(appErrorDetailEntry(errorPath, objectRemovedElsewhereMessage))
      return Promise.reject(refusal)
    }
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, kind, object, nowMs(), vaultId)
    const attribution = options?.agentRunId ? { agentRunId: options.agentRunId } : {}
    const write = createOnly
      ? vaultWriteCoordinator.saveObjectMutation(vaultPath, kind, object, draftSaveToken.generation, { ...options, createOnly: true })
      : options?.fromDisk
        ? vaultWriteCoordinator.saveObjectMutation(vaultPath, kind, object, draftSaveToken.generation, {
          ...attribution,
          fromDisk: options.fromDisk,
        })
        : vaultWriteCoordinator.saveObjectMutation(vaultPath, kind, object, draftSaveToken.generation, ...(options?.agentRunId ? [attribution] : []))
    return (async () => {
      try {
        const result = await write
        markLocalObjectWriteConfirmed(localObjectMergeHintsRef.current, object.id, nowMs())
        if (localObjectMergeHintsRef.current.deletes.has(object.id)) return result
        markWorkspaceObjectPersisted(object.id)
        if (errorPath) resolveAppErrorOperation(errorPath, 'save')
        clearDraftForCompletedSave(draftSaveToken)
        finishFieldUndoSession(object.id)
        return result
      } catch (error) {
        clearLocalObjectWriteHint(localObjectMergeHintsRef.current, object.id)
        if (errorPath) showAppError(vaultWriteErrorEntry(errorPath, error, 'object-save-failed', kind), { supersedes: 'save' })
        throw error
      }
    })()
  }

  async function persistWorkspaceObject(kind: ObjectKind, object: WorkspaceObject, errorPath?: string, options?: SaveObjectOptions) {
    await persistWorkspaceObjectMutation(kind, object, errorPath, options)
  }

  function isDraftFieldEligibleForSaveCleanup(field: string) {
    return !isTransientDraftField(field)
  }

  function draftFieldMatchesSavedObject(kind: ObjectKind, object: WorkspaceObject, field: string, value: unknown) {
    // The transcript journal's markers are a machine field with a draft: it clears like a user field once the record holds the same value.
    if (!cleanupDraftKeysFromSaveFields(saveFieldsOfKind(kind)).has(field) && !fieldClearsMatchingDraft(kind, field)) return false
    const saved = (object as unknown as Record<string, unknown>)[field]
    // An emptied draft is what a save leaves out of the file.
    if (saved === undefined) return value === '' || (Array.isArray(value) && value.length === 0)
    return deepEqual(value, saved)
  }

  function clearDraftForCompletedSave(token: DraftSaveToken) {
    clearSavedDraftFieldsRefIfUnchanged(
      objectFieldDraftsRef,
      setObjectFieldDrafts,
      token,
      draftSaveGenerations.isLatest,
    )
  }

  /** Ids `removeWorkspaceObjectFromState` dropped from the persisted set, until their delete reads them. */
  const removedPersistedIds = new Set<string>()

  function removeWorkspaceObjectFromState(objectId: string) {
    const removedObject = workspaceObjectsRef.current.find((item) => item.id === objectId)
    const kind = objectKindForId(objectId)
    if (kind) markLocalObjectDeleteStarted(localObjectMergeHintsRef.current, kind, objectId, nowMs())
    if (kind) objectRepository?.invalidate(kind, objectId)
    if (persistedObjectIdsRef.current.has(objectId)) removedPersistedIds.add(objectId)
    setWorkspaceObjects((current) => {
      const next = current.filter((item) => item.id !== objectId)
      workspaceObjectsRef.current = next
      return next
    })
    // In-app state only: the delete's read-model hook drops the rows once the file is
    // gone, so a delete that fails never leaves the index without a file's rows (STORE-2).
    setPersistedObjectIds((current) => {
      if (!current.has(objectId)) return current
      const next = new Set(current)
      next.delete(objectId)
      persistedObjectIdsRef.current = next
      return next
    })
    return removedObject
  }

  /** Objects `beginObjectDelete` took out of state, until their delete lands or fails. */
  const deleting = new Map<string, { object: WorkspaceObject | undefined; wasPersisted: boolean }>()

  /**
   * Before a delete operation's batch: the object leaves state, and an editor still open on it
   * must never save it back (objectDeletedLocally), even when the delete takes a while (APP-4).
   */
  function beginObjectDelete(objectId: string) {
    const wasPersisted = persistedObjectIdsRef.current.has(objectId) || removedPersistedIds.delete(objectId)
    markObjectDeletedHere(localObjectMergeHintsRef.current, objectId, vaultId)
    const object = removeWorkspaceObjectFromState(objectId)
    removedPersistedIds.delete(objectId)
    deleting.set(objectId, { object, wasPersisted })
  }

  /** The batch landed (`landed`) or failed: a failure puts state and hints back as they were. */
  function endObjectDelete(objectId: string, landed: boolean) {
    const taken = deleting.get(objectId)
    deleting.delete(objectId)
    if (landed) {
      markLocalObjectDeleteConfirmed(localObjectMergeHintsRef.current, objectId, nowMs())
      return
    }
    clearLocalObjectDeleteHint(localObjectMergeHintsRef.current, objectId, vaultId)
    if (!taken?.object) return
    upsertWorkspaceObject(taken.object)
    if (taken.wasPersisted) markWorkspaceObjectPersisted(objectId)
  }

  return {
    upsertWorkspaceObject, markWorkspaceObjectPersisted,
    persistWorkspaceObject, persistWorkspaceObjectMutation,
    removeWorkspaceObjectFromState, beginObjectDelete, endObjectDelete,
  }
}
