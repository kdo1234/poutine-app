import type { Dispatch, SetStateAction } from 'react'
import type { WorkspaceObject } from '../domain/types'
import type { LocalObjectMergeHints } from './localObjectMergeHints'
import { applyScopedLoadedObjects } from './localObjectMergeHints'
import { objectIdFromPath } from '../domain/objectStorage'
import { loadVaultFiles } from './vault'
import { vaultRelativeIndexPath } from './readModel/indexPaths'
import { awaitDeviceIndexWrites } from './deviceIndexService'
import { joinVaultPath } from '../domain/vaultPathIdentity'

/** A path the sync/queue changed locally. `status` is a git short status: "D" is a
 *  deletion, anything else (A/M/R/…) is an add/modify. */
export interface ScopedReindexChange {
  path: string
  status: string
}

export interface ScopedVaultReindexDeps {
  root: string
  setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>>
  setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>>
  hints: LocalObjectMergeHints
  /** Wall clock for merge-hint expiry. The caller owns the read (domain-clock-calls). */
  nowMs: () => number
  onIncomingWorkspaceObjects?: (objects: readonly WorkspaceObject[]) => void
  /**
   * What the read found, live (SE4): the vault-relative paths it read (deleted ones included)
   * and the files among them it could not read. The window shows each as a notice that
   * resolves itself once a later read of that file succeeds.
   */
  reportReadErrors: (root: string, readPaths: readonly string[], errors: readonly { path: string; message: string }[]) => void
}

/** One scoped refresh at a time per vault root (see applyScopedVaultReindex). */
const scopedReindexQueues = new Map<string, Promise<unknown>>()

/**
 * The window's side of a scoped change (a sync report, the write queue's change events): the
 * device index owner indexes the same paths itself (READ-6, it learns them from the queue or
 * the sync, never from the window); the window reads just those files to bring its loaded
 * records (and the persisted-id set) up to date, then waits until the index holds the change
 * (read-your-writes). A file that could not be read keeps its records as they were, and is
 * reported (`reportReadErrors`) until a read of it succeeds (SE4). Never a
 * vault rescan (STORE-11). Refreshes of one vault run one at a time, in order. Resolves false
 * when the device index could not confirm it holds the change (the write's `readModelStatus`
 * is then not `applied`).
 */
export function applyScopedVaultReindex(
  deps: ScopedVaultReindexDeps,
  changes: readonly ScopedReindexChange[],
): Promise<boolean> {
  const queueKey = deps.root
  const previous = scopedReindexQueues.get(queueKey) ?? Promise.resolve()
  const run = (async () => {
    // best-effort: a failed earlier reindex must not block the next
    await previous.catch(() => undefined)
    return applyScopedLoadedChanges(deps, changes)
  })()
  scopedReindexQueues.set(queueKey, run)
  void run.finally(() => {
    if (scopedReindexQueues.get(queueKey) === run) scopedReindexQueues.delete(queueKey)
  // best-effort: the detached cleanup chain drops a rejection the caller already receives
  }).catch(() => undefined)
  return run
}

type ScopedLoad = { objects: WorkspaceObject[]; deletedIds: Set<string>; readPaths: string[]; errors: { path: string; message: string }[] }

/** The changed paths' objects read from their files, and the deleted ones. */
async function loadScopedChanges(root: string, changes: readonly ScopedReindexChange[]): Promise<ScopedLoad> {
  const toAbs = (path: string) => joinVaultPath(root, path.replace(/^\/+/, ''))
  const modifiedPaths = changes.filter((entry) => entry.status !== 'D').map((entry) => toAbs(entry.path))
  const readPaths = changes.map((entry) => vaultRelativeIndexPath(root, entry.path).replace(/^\/+/, ''))
  const deletedPaths = changes.filter((entry) => entry.status === 'D').map((entry) => vaultRelativeIndexPath(root, entry.path).replace(/^\/+/, ''))
  // SD2: only an object's own file names an object; removing a copy of it deletes nothing.
  const deletedIds = new Set(deletedPaths.flatMap((path) => objectIdFromPath(path)?.id ?? []))
  const loaded = modifiedPaths.length > 0
    ? await loadVaultFiles(root, modifiedPaths)
    : { root, sessions: [], objects: [], errors: [], invalidWorkspacePaths: [] }
  const errors = loaded.errors.map((error) => ({ path: vaultRelativeIndexPath(root, error.path).replace(/^\/+/, ''), message: error.message }))
  return { objects: loaded.objects, deletedIds, readPaths, errors }
}

/** Brings the loaded records (and the persisted-id set) up to date with what was read. */
function patchLoadedRecords(deps: ScopedVaultReindexDeps, loaded: ScopedLoad) {
  deps.reportReadErrors(deps.root, loaded.readPaths, loaded.errors)
  deps.onIncomingWorkspaceObjects?.(loaded.objects)
  deps.setWorkspaceObjects((current) => applyScopedLoadedObjects(current, loaded.objects, loaded.deletedIds, deps.hints, deps.nowMs()))
  deps.setPersistedObjectIds((current) => {
    const next = new Set(current)
    for (const object of loaded.objects) next.add(object.id)
    for (const id of loaded.deletedIds) next.delete(id)
    return next
  })
}

async function applyScopedLoadedChanges(deps: ScopedVaultReindexDeps, changes: readonly ScopedReindexChange[]): Promise<boolean> {
  patchLoadedRecords(deps, await loadScopedChanges(deps.root, changes))
  return awaitDeviceIndexWrites(deps.root)
}
