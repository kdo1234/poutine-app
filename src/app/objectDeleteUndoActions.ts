import { errorMessage } from '../domain/errors'
import { countLabelWithZero } from '../domain/listCounts'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { NoteRecord, ObjectKind } from '../domain/types'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { deletedObjectUndoNotice, deletedObjectUndoNoticeKey } from '../domain/appNotices'
import { noteChatRestored } from '../services/chatVault'
import { publishAppNotice, resolveAppNotice } from './appNoticeStore'
import {
  deleteOperationBound, purgeDeleteOperationEntry, reconcileDeleteOperations, undoDeleteOperation,
  type DeleteOperationEntry, type DeleteOperationPorts, type DeleteUndoResult,
} from './objectDeleteOperation'

export type DeleteUndoDeps = {
  ports: DeleteOperationPorts
  vaultPath: string
  entries: () => readonly DeleteOperationEntry[]
  setEntries: (entries: DeleteOperationEntry[]) => void
  setRecoveryMessage: (message: string) => void
}

/** Newest first, bound 20. An entry pushed past the bound is purged for good. */
export async function recordDeleteOperation(deps: DeleteUndoDeps, entry: DeleteOperationEntry) {
  const next = [entry, ...deps.entries()]
  deps.setEntries(next.slice(0, deleteOperationBound))
  syncDeletedObjectUndoNotice(next)
  for (const old of next.slice(deleteOperationBound)) await purgeDeleteOperationEntry(deps.ports, old)
}

/** What the toast calls the operation: its one member's own title (the manifest title is the dialog's label, `task "Pay rent"`). */
const operationTitle = (entry: DeleteOperationEntry) => entry.manifest.members.length === 1 ? (entry.manifest.members[0]?.title ?? entry.manifest.title) : entry.manifest.title

export function undoMessage(result: DeleteUndoResult, title: string): string {
  const total = result.restored + result.alreadyBack + result.failed.length
  if (result.failed.length > 0) return `Restored ${result.restored} of ${total}. ${countLabelWithZero(result.failed.length, 'item')} couldn't be restored.`
  if (total === 1) return result.alreadyBack === 1 ? `"${title}" was already back.` : `Restored "${title}".`
  return result.alreadyBack > 0 ? `Restored ${result.restored} items. ${result.alreadyBack} were already back.` : `Restored ${result.restored} items.`
}

/** A note open in an editor while its delete is undone shows its restored body. */
async function replaceRestoredNoteBodies(deps: DeleteUndoDeps, entry: DeleteOperationEntry, failed: DeleteUndoResult['failed']) {
  const { hasOpenNoteEditor, replaceRestoredOpenNoteBody } = await import('./noteCheckboxProjection')
  for (const member of entry.manifest.members) {
    const file = member.files[0]
    if (!file || failed.includes(member) || !hasOpenNoteEditor(deps.vaultPath, member.id)) continue
    // best-effort: the open editor keeps its text when the restored file can't be read back
    const text = await deps.ports.readText(file).catch(() => null)
    if (text === null) continue
    const body = (parseWorkspaceObjectForKind(text, member.kind as ObjectKind) as Partial<NoteRecord>).body
    if (typeof body === 'string') replaceRestoredOpenNoteBody(deps.vaultPath, member.id, body)
  }
}

export async function undoLastDeleteOperation(deps: DeleteUndoDeps) {
  const [entry, ...rest] = deps.entries()
  if (!entry) return deps.setRecoveryMessage('No deleted object to restore.')
  const result = await undoDeleteOperation(deps.ports, entry)
  const next = result.entry ? [result.entry, ...rest] : rest
  deps.setEntries(next)
  syncDeletedObjectUndoNotice(next)
  deps.setRecoveryMessage(undoMessage(result, operationTitle(entry)))
  for (const member of entry.manifest.members) if (member.kind === 'chat' && !result.failed.includes(member)) noteChatRestored(deps.vaultPath, member.id)
  await replaceRestoredNoteBodies(deps, entry, result.failed)
}

/** Newest first. A pending delete whose folder was not in `loaded` stays; one that was is the loaded copy. */
function mergeLoadedEntries(pending: readonly DeleteOperationEntry[], loaded: readonly DeleteOperationEntry[]): DeleteOperationEntry[] {
  const loadedDirs = new Set(loaded.map((entry) => entry.trashDir))
  const fresh = pending.filter((entry) => !loadedDirs.has(entry.trashDir))
  return [...fresh, ...loaded].slice(0, deleteOperationBound)
}

let deleteUndoLoadTicket = 0
let watchedDeleteUndoVault = ''

/**
 * Startup and vault switch: the operations' folders replace the in-memory list (APP-1: out of the shell).
 * `storeEntries` only stores the list: a list read back from the vault is no new delete, so it never
 * shows the Deleted toast again after a restart (Undo still finds the entries); a list that comes
 * back empty clears a stale toast.
 */
export function watchDeletedObjectUndoVault(
  vaultPath: string,
  workspaceReady: boolean,
  ports: DeleteOperationPorts,
  entries: () => readonly DeleteOperationEntry[],
  storeEntries: (entries: DeleteOperationEntry[]) => void,
): () => void {
  const store = (next: DeleteOperationEntry[]) => {
    storeEntries(next)
    if (next.length === 0) resolveAppNotice(deletedObjectUndoNoticeKey)
  }
  const ticket = ++deleteUndoLoadTicket
  const switched = watchedDeleteUndoVault !== vaultPath
  watchedDeleteUndoVault = vaultPath
  let cancelled = false
  if (switched || vaultPath === noVaultSelectedLabel) store([])
  if (!workspaceReady || vaultPath === noVaultSelectedLabel) return () => { cancelled = true }
  void (async () => {
    try {
      const loaded = await reconcileDeleteOperations(ports)
      if (cancelled || ticket !== deleteUndoLoadTicket) return
      store(mergeLoadedEntries(entries(), loaded))
    } catch (error: unknown) {
      recordRuntimeDiagnostic({ category: 'vault', event: 'delete_undo_rebuild_failed', details: { message: errorMessage(error) } })
    }
  })()
  return () => { cancelled = true }
}

/** After a delete or an Undo, the toast follows the stack: the latest title, or none once the stack is empty (FR13). */
function syncDeletedObjectUndoNotice(entries: readonly DeleteOperationEntry[]) {
  const top = entries[0]
  if (!top) {
    resolveAppNotice(deletedObjectUndoNoticeKey)
    return
  }
  const count = top.manifest.members.length
  publishAppNotice(count > 1 ? deletedObjectUndoNotice('', count) : deletedObjectUndoNotice(operationTitle(top)))
}
