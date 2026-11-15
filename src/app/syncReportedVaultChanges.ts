import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import type { VaultChangeEvent } from '../domain/types'
import type { SyncEvent } from './syncBridge'

/**
 * The vault files a sync reported changing (STORE-9): with the write queue's own change
 * events, the only thing that makes a window reindex a file. Only Poutine writes the vault,
 * so nothing on disk is watched; a sync (the Mac helper, another process, or the iOS plugin)
 * reports what it changed instead:
 * - a finished sync's `changedPaths`: the paths the merge or fast-forward changed, and for a
 *   sync that stopped on a conflict the files its merge wrote into the working tree (the
 *   peer's clean changes, the partial merges) though it committed nothing;
 * - a conflict resolution's `objectPath` (the helper rewrote and committed that object), and
 *   the files an "Apply deletions" removed (its `changedPaths`).
 * Returns null for a completed or conflicted sync without `changedPaths` (it couldn't say what
 * it changed: the caller reindexes the vault rather than guessing "nothing"); [] for a failed
 * sync that names nothing, and for any other event.
 */
export function syncReportedVaultChanges(root: string, event: SyncEvent): VaultChangeEvent[] | null {
  const reported = (changedPaths: NonNullable<SyncEvent['changedPaths']>) =>
    changedPaths.map((changed) => vaultChangeEvent(root, changed.path, changed.status === 'D' ? 'unlink' : 'change', 'sync'))
  if (event.kind === 'sync_complete') {
    if (!Array.isArray(event.changedPaths)) return event.status === 'error' ? [] : null
    return reported(event.changedPaths)
  }
  if (event.kind !== 'sync_conflict_resolved' && event.kind !== 'sync_conflict_updated') return []
  // A dismissed copy (discard) changes no object; re-reading it is harmless. "Apply
  // deletions" (Y2) reports the files it removed in `changedPaths`.
  return [
    ...(event.objectPath ? [vaultChangeEvent(root, event.objectPath, 'change', 'sync')] : []),
    ...reported(Array.isArray(event.changedPaths) ? event.changedPaths : []),
  ]
}
