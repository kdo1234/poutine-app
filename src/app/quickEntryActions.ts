import { inboxObjectsFromImport, quickEntryMentions, type InboxImportInput } from '../domain/inboxImport'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import { vaultPathForObject } from '../domain/objectSchemas'
import type { MountedVaultRuntime } from './mountedVaultRuntime'
import { VaultObjectExistsError } from '../services/vaultSaveErrors'
import { mutationFailure, type ObjectMutationReport, type SaveManyRequest } from './objectMutationCoordinator'
import type { ReadModelReader } from '../services/readModel/client/types'
import { readListRows } from '../services/readModel/client/typedReads'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { resolveTypedMentions } from './personDirectory'
import { trackedSave } from './pendingSaves'
import { publishTaskCreatedNotice } from './appNoticeStore'
import { quickAddCreatedMutations } from './quickAddRecords'
import { logRuntimeError } from '../services/logger'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowDate } from '../domain/dateKeys'

/** Who resolves a capture's @names: the vault's read model, and "me". */
type QuickEntryPeopleDeps = {
  readModel: ReadModelReader | null
  currentUserId: string
}

/**
 * The capture's objects, its @names resolved once, here, at the save (KIND-3, Promote's rule): one
 * matching person is assigned and cut from the title; none, or several, stay as text.
 */
async function capturedObjects(input: InboxImportInput, people: QuickEntryPeopleDeps) {
  const today = input.today ?? nowDate()
  const names = quickEntryMentions({ ...input, today })
  const resolved = names.length > 0
    ? await resolveTypedMentions(people.readModel, names, { currentUserId: people.currentUserId })
    : []
  const ids = new Map<string, string>()
  names.forEach((name, index) => {
    const person = resolved[index]
    if (person?.id && !person.ambiguousIds?.length) ids.set(name, person.id)
  })
  return inboxObjectsFromImport({ ...input, today, people: ids })
}

export type QuickEntryPersistenceDeps = QuickEntryPeopleDeps & {
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  vaultPath: string
  writeBinaryFile: (path: string, bytes: Uint8Array) => Promise<unknown>
}

/** Tracked (E12): a capture reads people and writes its assets before its save is dispatched; a quit waits for all of it. */
export const persistQuickEntryImport = trackedSave(persistQuickEntryImportUntracked)

async function persistQuickEntryImportUntracked(
  deps: QuickEntryPersistenceDeps,
  input: InboxImportInput,
) {
  const entries = await capturedObjects(input, deps)
  if (entries.length === 0) return false
  for (const entry of entries) {
    for (const asset of entry.assets ?? []) {
      await deps.writeBinaryFile(joinVaultPath(deps.vaultPath, asset.vaultRelativePath), asset.bytes)
    }
  }
  const report = await deps.saveManyObjectMutations({
    source: 'quick-entry',
    // People the capture's "Create person" rows named come first, in the same batch as the task.
    mutations: [...quickAddCreatedMutations(input.created ?? []), ...entries.map((entry) => ({
      type: 'save' as const,
      kind: entry.kind,
      object: entry.object,
      errorPath: vaultPathForObject(entry.kind, entry.object.id),
    }))],
  })
  const failed = mutationFailure(report)
  if (failed) {
    throw new Error(failed.message ?? 'Unable to add to Inbox.')
  }
  // The standard Created · Open · Undo, for each task saved to this window's vault. A capture sent to another vault has none: its Open and Undo would act on this one.
  for (const entry of entries) if (entry.created) publishTaskCreatedNotice(entry.created)
  return true
}

/**
 * A capture whose destination is another mounted vault (multi-vault M2: the
 * Quick Entry "Save to vault" choice): written through that vault's own runtime — its
 * write coordinator refuses every other root — into its Inbox, created there
 * first when the vault has none.
 */
export const persistQuickEntryToMountedVault = trackedSave(persistQuickEntryToMountedVaultUntracked)

async function persistQuickEntryToMountedVaultUntracked(
  deps: {
    runtime: Pick<MountedVaultRuntime, 'path' | 'writeCoordinator' | 'vaultId'>
    /** The window's read model; read here scoped to the destination vault. */
    readModel: ReadModelReader | null
    currentUserId: string
    writeBinaryFile: (path: string, bytes: Uint8Array) => Promise<unknown>
  },
  input: InboxImportInput,
) {
  const root = trimTrailingSlashes(deps.runtime.path)
  // A project picked in that vault (its id, from its own search), else that vault's Inbox.
  const projectId = input.projectId?.trim() || inboxProjectId
  // The index may only let this write be skipped; absence is confirmed by the file:
  // create-if-absent, and an Inbox that already exists is left as it is (READ-3).
  const vaultReadModel = deps.readModel?.withScope(deps.runtime.vaultId) ?? null
  // People belong to that vault too: its own index resolves the capture's @names.
  const entries = await capturedObjects({ ...input, projectId }, { readModel: vaultReadModel, currentUserId: deps.currentUserId })
  if (entries.length === 0) return false
  let indexHasInbox = projectId !== inboxProjectId
  if (vaultReadModel && !indexHasInbox) {
    try {
      const result = await readListRows(vaultReadModel, { kind: 'project', filters: { id: inboxProjectId, archive: 'withArchived' }, page: { limit: 1, offset: 0 } })
      indexHasInbox = result.rows.length > 0
    } catch (error) {
      logRuntimeError('index.inbox_lookup_failed', error)
    }
  }
  if (!indexHasInbox) {
    await deps.runtime.writeCoordinator.saveObjectMutation(root, 'project', inboxProjectRecord(), 0, { createOnly: true }).catch((error: unknown) => {
      if (!(error instanceof VaultObjectExistsError)) throw error
    })
  }
  for (const entry of entries) {
    for (const asset of entry.assets ?? []) await deps.writeBinaryFile(joinVaultPath(root, asset.vaultRelativePath), asset.bytes)
  }
  // People the capture's "Create person" rows named, before the task that refers to them.
  for (const mutation of quickAddCreatedMutations(input.created ?? [])) await deps.runtime.writeCoordinator.saveObject(root, mutation.kind, mutation.object)
  for (const entry of entries) await deps.runtime.writeCoordinator.saveObject(root, entry.kind, entry.object)
  return true
}
