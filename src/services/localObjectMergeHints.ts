import { deepEqual } from '../domain/deepEqual'
import type { ObjectKind, WorkspaceObject } from '../domain/types'

type LocalObjectWriteEntry = {
  kind: ObjectKind
  object: WorkspaceObject
  savedAtMs: number
  confirmedAtMs?: number
}

type LocalObjectDeleteEntry = {
  kind: ObjectKind
  deletedAtMs: number
  confirmedAtMs?: number
}

export type LocalObjectMergeHints = {
  writes: Map<string, LocalObjectWriteEntry>
  deletes: Map<string, LocalObjectDeleteEntry>
  /**
   * Objects this window deleted. Unlike `deletes` (a merge hint, dropped once a load or
   * scoped reindex reflects the delete), this lasts until something writes the object
   * again (an explicit save such as the delete undo) or a load finds it on disk again.
   * Keyed by object id, then by the vault it was deleted in (multi-vault: the same id in
   * another mounted vault is another object). See objectDeletedLocally.
   */
  deletedHere?: Map<string, Set<string>>
  /**
   * Objects whose file a change from outside this window removed (a sync, another app, a rename
   * outside Poutine: the old path is gone), FR6/FR7. A save never recreates one silently: only an
   * explicit restore (forgetObjectRemovedElsewhere) or the file showing up again clears it.
   */
  removedElsewhere?: Set<string>
}

const localObjectMergeHintTtlMs = 10_000

export const objectRemovedElsewhereMessage = 'This was deleted or moved outside Poutine (by a sync or another app), so it was not saved over. Restore it from its panel to keep it.'

/** A change from outside removed the object's file (see `removedElsewhere`). */
export function objectRemovedElsewhere(hints: LocalObjectMergeHints, objectId: string | null | undefined) {
  return Boolean(objectId && hints.removedElsewhere?.has(objectId))
}

/** The user chose to keep the object after all (Restore): the next save writes its file again. */
export function forgetObjectRemovedElsewhere(hints: LocalObjectMergeHints, objectId: string) {
  hints.removedElsewhere?.delete(objectId)
}

/** The single owner of the removed-outside mark: skips an object this window deleted itself. */
function markRemovedElsewhereUnlessDeletedHere(hints: LocalObjectMergeHints, objectId: string) {
  const deletedByThisWindow = hints.deletes.has(objectId) || hints.deletedHere?.has(objectId) === true
  if (!deletedByThisWindow) (hints.removedElsewhere ??= new Set()).add(objectId)
}

const mergeHintsByVault = new Map<string, () => LocalObjectMergeHints>()

/** The vault's merge hints, so a panel can ask about (and restore) an object removed elsewhere. */
export function bindVaultMergeHints(vaultId: string, read: (() => LocalObjectMergeHints) | null) {
  if (!vaultId) return
  if (read) mergeHintsByVault.set(vaultId, read)
  else mergeHintsByVault.delete(vaultId)
}

export function forgetObjectRemovedElsewhereInBoundVault(objectId: string, vaultId: string | undefined) {
  const hints = vaultId ? mergeHintsByVault.get(vaultId)?.() : undefined
  if (hints) forgetObjectRemovedElsewhere(hints, objectId)
}

export function createLocalObjectMergeHints(): LocalObjectMergeHints {
  return { writes: new Map(), deletes: new Map(), deletedHere: new Map() }
}

/** Clears `objectId`'s deleted-here mark in `vaultId`, or in every vault when it is not given. */
function clearDeletedHere(hints: LocalObjectMergeHints, objectId: string, vaultId?: string) {
  const vaults = hints.deletedHere?.get(objectId)
  if (!vaults) return
  if (vaultId === undefined) vaults.clear()
  else vaults.delete(vaultId)
  if (vaults.size === 0) hints.deletedHere?.delete(objectId)
}

/** A load found the object's file: neither its deleted-here nor its removed-elsewhere mark holds. */
function clearMarksOfObjectFoundOnDisk(hints: LocalObjectMergeHints, objectId: string) {
  clearDeletedHere(hints, objectId)
  hints.removedElsewhere?.delete(objectId)
}

/** `vaultId`: the vault the write goes to (its deleted-here mark there clears; every vault's when not given). */
export function markLocalObjectWriteStarted(
  hints: LocalObjectMergeHints,
  kind: ObjectKind,
  object: WorkspaceObject,
  nowMs: number,
  vaultId?: string,
) {
  hints.deletes.delete(object.id)
  clearDeletedHere(hints, object.id, vaultId)
  hints.writes.set(object.id, { kind, object, savedAtMs: nowMs })
}

export function markLocalObjectWriteConfirmed(
  hints: LocalObjectMergeHints,
  objectId: string,
  nowMs: number,
) {
  const entry = hints.writes.get(objectId)
  if (!entry) return
  hints.writes.set(objectId, { ...entry, confirmedAtMs: nowMs })
}

export function clearLocalObjectWriteHint(hints: LocalObjectMergeHints, objectId: string) {
  hints.writes.delete(objectId)
}

export function markLocalObjectDeleteStarted(
  hints: LocalObjectMergeHints,
  kind: ObjectKind,
  objectId: string,
  nowMs: number,
) {
  hints.writes.delete(objectId)
  hints.deletes.set(objectId, { kind, deletedAtMs: nowMs })
}

export function markLocalObjectDeleteConfirmed(
  hints: LocalObjectMergeHints,
  objectId: string,
  nowMs: number,
) {
  const entry = hints.deletes.get(objectId)
  if (!entry) return
  hints.deletes.set(objectId, { ...entry, confirmedAtMs: nowMs })
}

export function clearLocalObjectDeleteHint(hints: LocalObjectMergeHints, objectId: string, vaultId?: string) {
  hints.deletes.delete(objectId)
  clearDeletedHere(hints, objectId, vaultId)
}

/** This window deletes `objectId` in `vaultId` (see objectDeletedLocally); a failed delete clears it (clearLocalObjectDeleteHint). */
export function markObjectDeletedHere(hints: LocalObjectMergeHints, objectId: string, vaultId: string) {
  const deletedHere = (hints.deletedHere ??= new Map<string, Set<string>>())
  const vaults = deletedHere.get(objectId) ?? new Set<string>()
  vaults.add(vaultId)
  deletedHere.set(objectId, vaults)
}

/**
 * This window deleted `objectId` and nothing has written it, or found it on disk, since.
 * An editor still open on it must not save it back: with the object gone from the
 * records, its editor state is a blank object of the same id, and a save-before-close or
 * autosave recreated the deleted file as a blank one. An explicit save (the delete undo)
 * writes it and clears this (markLocalObjectWriteStarted).
 */
export function objectDeletedLocally(hints: LocalObjectMergeHints, objectId: string | null | undefined, vaultId: string) {
  return Boolean(objectId && hints.deletedHere?.get(objectId)?.has(vaultId))
}

/** Drops deleted-here marks for `vaultId` only. A switch leaves the vault; marks in other vaults stay (APP-4). */
export function clearDeletedHereForVault(hints: LocalObjectMergeHints, vaultId: string) {
  const deletedHere = hints.deletedHere
  if (!deletedHere || !vaultId) return
  for (const [objectId, vaults] of deletedHere) {
    if (!vaults.delete(vaultId)) continue
    if (vaults.size === 0) deletedHere.delete(objectId)
  }
}

const deletedLocallyByVault = new Map<string, (objectId: string) => boolean>()

/** The vault's deleted-here set, so a save that awaited can ask again (APP-4). */
export function bindVaultDeletedLocally(vaultId: string, reader: ((objectId: string) => boolean) | null) {
  if (!vaultId) return
  if (reader) deletedLocallyByVault.set(vaultId, reader)
  else deletedLocallyByVault.delete(vaultId)
}

function objectDeletedInBoundVault(objectId: string, vaultId: string) {
  return deletedLocallyByVault.get(vaultId)?.(objectId) ?? false
}

/** True when this window deleted the object while a draft save was still resolving (APP-4). */
export function draftSaveLostToLocalDelete(objectId: string, vaultId: string | undefined) {
  return Boolean(objectId && vaultId && objectDeletedInBoundVault(objectId, vaultId))
}

function pruneLocalObjectMergeHints(
  hints: LocalObjectMergeHints,
  nowMs: number,
  ttlMs = localObjectMergeHintTtlMs,
) {
  for (const [id, entry] of hints.writes) {
    if (entry.confirmedAtMs !== undefined && nowMs - entry.confirmedAtMs > ttlMs) hints.writes.delete(id)
  }
  for (const [id, entry] of hints.deletes) {
    if (entry.confirmedAtMs !== undefined && nowMs - entry.confirmedAtMs > ttlMs) hints.deletes.delete(id)
  }
}

function isLoadedObjectNewerThanLocal(loaded: WorkspaceObject, local: WorkspaceObject): boolean {
  const loadedUpdatedAt = loaded.updatedAt ?? ''
  const localUpdatedAt = local.updatedAt ?? ''
  return Boolean(loadedUpdatedAt && localUpdatedAt && loadedUpdatedAt > localUpdatedAt)
}


function preserveCurrentObjectIfUnchanged(
  currentById: ReadonlyMap<string, WorkspaceObject>,
  loadedObject: WorkspaceObject,
): WorkspaceObject {
  const currentObject = currentById.get(loadedObject.id)
  return currentObject && deepEqual(currentObject, loadedObject) ? currentObject : loadedObject
}

export function mergeLoadedWorkspaceObjects(
  current: readonly WorkspaceObject[],
  loaded: readonly WorkspaceObject[],
  hints: LocalObjectMergeHints,
  nowMs: number,
): WorkspaceObject[] {
  pruneLocalObjectMergeHints(hints, nowMs)

  const mergedById = new Map<string, WorkspaceObject>()
  const currentById = new Map(current.map((object) => [object.id, object]))
  const currentOrder = new Map(current.map((object, index) => [object.id, index]))
  const loadedIds = new Set<string>()

  for (const loadedObject of loaded) {
    loadedIds.add(loadedObject.id)
    const deleteEntry = hints.deletes.get(loadedObject.id)
    if (deleteEntry) {
      if (deleteEntry.confirmedAtMs !== undefined) {
        hints.deletes.delete(loadedObject.id)
      } else {
        continue
      }
    }
    // On disk again (re-created elsewhere, or a restore): its editor may save it.
    clearMarksOfObjectFoundOnDisk(hints, loadedObject.id)

    const writeEntry = hints.writes.get(loadedObject.id)
    if (writeEntry) {
      if (writeEntry.confirmedAtMs !== undefined && !deepEqual(loadedObject, writeEntry.object)) {
        hints.writes.delete(loadedObject.id)
        mergedById.set(loadedObject.id, preserveCurrentObjectIfUnchanged(currentById, loadedObject))
        continue
      }
      if (deepEqual(loadedObject, writeEntry.object) || isLoadedObjectNewerThanLocal(loadedObject, writeEntry.object)) {
        hints.writes.delete(loadedObject.id)
        mergedById.set(loadedObject.id, preserveCurrentObjectIfUnchanged(currentById, loadedObject))
      } else {
        mergedById.set(loadedObject.id, writeEntry.object)
      }
      continue
    }

    mergedById.set(loadedObject.id, preserveCurrentObjectIfUnchanged(currentById, loadedObject))
  }

  for (const [id, writeEntry] of hints.writes) {
    if (loadedIds.has(id)) continue
    if (writeEntry.confirmedAtMs !== undefined) {
      hints.writes.delete(id)
    } else {
      mergedById.set(id, writeEntry.object)
    }
  }

  // A full reload is the whole vault truth: a current object whose file is gone and that no
  // in-flight local write keeps was removed from outside (same mark as the scoped reload).
  for (const id of currentById.keys()) {
    if (!mergedById.has(id)) markRemovedElsewhereUnlessDeletedHere(hints, id)
  }

  const merged = [...mergedById.values()].sort((left, right) => {
    const leftOrder = currentOrder.get(left.id)
    const rightOrder = currentOrder.get(right.id)
    if (leftOrder === undefined && rightOrder === undefined) return 0
    if (leftOrder === undefined) return 1
    if (rightOrder === undefined) return -1
    return leftOrder - rightOrder
  })
  return merged.length === current.length && merged.every((object, index) => object === current[index])
    ? current as WorkspaceObject[]
    : merged
}

/**
 * Apply a SCOPED set of changes to the current workspace objects: upsert the
 * `loadedChanged` objects and remove `deletedIds`, preserving every other current
 * object. Unlike `mergeLoadedWorkspaceObjects` (which treats `loaded` as the full
 * vault truth), this keeps objects that weren't part of the change set — for
 * incremental reindexing after a sync/watcher change that only touched a few paths.
 * Local write/delete hints win the same way they do for a full load.
 */
export function applyScopedLoadedObjects(
  current: readonly WorkspaceObject[],
  loadedChanged: readonly WorkspaceObject[],
  deletedIds: ReadonlySet<string>,
  hints: LocalObjectMergeHints,
  nowMs: number,
): WorkspaceObject[] {
  pruneLocalObjectMergeHints(hints, nowMs)
  const byId = new Map(current.map((object) => [object.id, object]))

  for (const loadedObject of loadedChanged) {
    const deleteEntry = hints.deletes.get(loadedObject.id)
    if (deleteEntry) {
      if (deleteEntry.confirmedAtMs !== undefined) {
        hints.deletes.delete(loadedObject.id)
      } else {
        byId.delete(loadedObject.id)
        continue
      }
    }
    clearMarksOfObjectFoundOnDisk(hints, loadedObject.id)
    const writeEntry = hints.writes.get(loadedObject.id)
    if (writeEntry) {
      if (writeEntry.confirmedAtMs !== undefined && !deepEqual(loadedObject, writeEntry.object)) {
        hints.writes.delete(loadedObject.id)
        byId.set(loadedObject.id, preserveCurrentObjectIfUnchanged(byId, loadedObject))
        continue
      }
      if (deepEqual(loadedObject, writeEntry.object) || isLoadedObjectNewerThanLocal(loadedObject, writeEntry.object)) {
        hints.writes.delete(loadedObject.id)
        byId.set(loadedObject.id, preserveCurrentObjectIfUnchanged(byId, loadedObject))
      } else {
        byId.set(loadedObject.id, writeEntry.object)
      }
      continue
    }
    byId.set(loadedObject.id, preserveCurrentObjectIfUnchanged(byId, loadedObject))
  }

  for (const id of deletedIds) {
    // A local in-flight write to a remotely-deleted object keeps the local copy.
    const writeEntry = hints.writes.get(id)
    if (writeEntry) {
      if (writeEntry.confirmedAtMs === undefined) continue
      hints.writes.delete(id)
    }
    markRemovedElsewhereUnlessDeletedHere(hints, id)
    if (hints.deletes.get(id)) hints.deletes.delete(id)
    byId.delete(id)
  }
  return [...byId.values()]
}
