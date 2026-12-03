import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { windowIsQuitting } from './windowQuitState'
import type { WorkspaceObject } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { applyScopedVaultReindex, type ScopedVaultReindexDeps } from '../services/scopedVaultReindex'
import { logRuntimeError } from '../services/logger'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { VaultObjectMutationResult } from '../services/vaultMutationTypes'
import { createVaultWriteCoordinator, type VaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { registerVaultWriteCoordinator } from '../services/vaultWriteCoordinatorRegistry'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { forgetNoteAssetCleanup, runNoteAssetCleanupAfterSave } from './noteAssetCleanup'
import type { LocalObjectMergeHints } from '../services/localObjectMergeHints'
import { showVaultReadErrors } from './appNoticeStore'
import { errorMessage } from '../domain/errors.ts'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { nowMs } from '../domain/dateKeys'

export type AppVaultWriteCoordinatorDeps = {
  vaultPath: string
  /** The vault's read model, for the reads that follow a write (note image cleanup).
   *  Absent: those reads are unknown and the cleanup keeps every file (READ-2). */
  readModel?: ReadModelReader | null
  setWorkspaceObjects: Dispatch<SetStateAction<WorkspaceObject[]>>
  setPersistedObjectIds: Dispatch<SetStateAction<Set<string>>>
  localObjectMergeHintsRef: MutableRefObject<LocalObjectMergeHints>
  onIncomingWorkspaceObjects?: (objects: readonly WorkspaceObject[]) => void
}

export function createAppVaultWriteCoordinator(deps: AppVaultWriteCoordinatorDeps): VaultWriteCoordinator {
  const coordinator: VaultWriteCoordinator = createVaultWriteCoordinator({
    hooks: {
      applyReadModelMutation: (result) => applyAppReadModelMutation(deps, result),
      // Main's vault write queue commits every write (STORE-9); a flush waits for it.
      drainVaultQueue: () => drainAppVaultQueue(deps.vaultPath),
      afterObjectMutation: (result, content) => {
        // Only objects whose editor requested an image cleanup have one pending (noteAssetCleanup.ts).
        if (!result.objectId) return
        const root = deps.vaultPath || result.vaultRoot
        if (result.operation === 'delete') {
          forgetNoteAssetCleanup(root, result.objectId)
          return
        }
        // Image files the editor removed: deleted only once this save and the read
        // model agree nothing references them (READ-2).
        if (content === undefined || result.readModelStatus !== 'applied') return
        // Not awaited: its deletions are coordinator jobs queued behind this one.
        void runNoteAssetCleanupAfterSave({
          root,
          noteId: result.objectId,
          savedContent: content,
          readModel: deps.readModel,
          deleteVaultFile: (path) => coordinator.deleteVaultFile(root, path),
        }).catch((error) => logRuntimeError('note_asset.cleanup_failed', error))
      },
    },
  })
  if (deps.vaultPath) registerVaultWriteCoordinator(deps.vaultPath, coordinator)
  return coordinator
}

/** What a scoped reindex of this window's state needs. */
export function scopedVaultReindexDeps(deps: AppVaultWriteCoordinatorDeps, root: string): ScopedVaultReindexDeps {
  return {
    root,
    setWorkspaceObjects: deps.setWorkspaceObjects,
    setPersistedObjectIds: deps.setPersistedObjectIds,
    hints: deps.localObjectMergeHintsRef.current,
    nowMs: () => nowMs(),
    onIncomingWorkspaceObjects: deps.onIncomingWorkspaceObjects,
    reportReadErrors: showVaultReadErrors,
  }
}

async function applyAppReadModelMutation(
  deps: AppVaultWriteCoordinatorDeps,
  result: VaultObjectMutationResult,
) {
  if (!result.relativePath) throw new Error('Saved object mutation did not include a relative path for read-model update.')
  const applied = await applyScopedVaultReindex(scopedVaultReindexDeps(deps, deps.vaultPath || result.vaultRoot), scopedReindexChangesForMutation(result))
  if (!applied) throw new Error(`Read-model scoped update failed for ${result.relativePath}.`)
}

function scopedReindexChangesForMutation(result: VaultObjectMutationResult) {
  if (result.operation === 'path-move') {
    if (!result.oldRelativePath || !result.newRelativePath) {
      throw new Error('Path-move mutation did not include old and new relative paths.')
    }
    return [
      { path: result.oldRelativePath, status: 'D' as const },
      { path: result.newRelativePath, status: 'M' as const },
    ]
  }
  return [{
    path: result.relativePath,
    status: result.operation === 'delete' ? 'D' as const : 'M' as const,
  }]
}

/** Waits for main's vault write queue to run and commit every write submitted so far. A failed
 *  commit stays pending in main for its next commit, so the drain records the rejection and resolves. */
async function drainAppVaultQueue(vaultPath: string) {
  const api = platformApi()
  const flush = api?.flushVaultGitCommits?.bind(api)
  // A quitting window's vault is being unmounted; main's quit commits it once (windowQuitState.ts).
  // "No vault selected" is not a folder. Flushing it asks main to trust a path it never mounted (SEC-1).
  if (!vaultPath || vaultPath === noVaultSelectedLabel || !flush || windowIsQuitting()) return
  try {
    await flush(vaultPath)
  } catch (error) {
    recordRuntimeDiagnostic({ category: 'vault', event: 'vault_queue_drain_failed', details: { root: vaultPath, reason: errorMessage(error) } })
  }
}
