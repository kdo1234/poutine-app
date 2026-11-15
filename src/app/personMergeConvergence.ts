import { vaultPathForObject } from '../domain/objectSchemas'
import { objectKindForId } from '../domain/objectKindConfig'
import { rewriteReferences } from '../domain/mergeHelpers'
import type { ObjectKind } from '../domain/types'
import type { ObjectHydrationResult, ObjectRepository } from '../services/objectRepository'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import type { ReadModelReader } from '../services/readModel/client/types'
import { readVaultFile } from '../services/vaultFileRead'
import { saveManySaveMutation, type ObjectMutationReport, type SaveManyRequest, throwIfMutationFailed } from './objectMutationCoordinator'
import { loadObjectReferrerObjects } from './objectReferrerObjects'
import { compareCodePoints } from '../domain/compareCodePoints'
import { joinVaultPath } from '../domain/vaultPathIdentity'

// Completes person merges the user accepted (the manual merge,
// personOrchestrators.personMergePeople, on this or another device): people
// are NEVER merged here (FR69: opening a vault, a sync or a reindex never
// merges two people because they share an address; that is only a "Possible
// duplicate" suggestion the user accepts through the manual merge). What this
// does converge: objects that still name a merged-away id (another device
// saved them before it saw the merge) are rewritten to the survivor. It only acts on
// ids whose person file is confirmed gone and that a survivor's synced
// `mergedIds` claims, so a vault where no merge happened is never written.
// Every device computes the same writes. It fails closed (READ-2): when the
// index can't list the referrers, or one can't be read, nothing is rewritten
// (the next run retries).

export type PersonMergeConvergenceDeps = {
  /** The vault's read model (merged-away ids, referrers, redirects). A failed read rejects the run. */
  readModel: ReadModelReader
  /** Fresh (not cached) object read from the vault, with its load status. */
  loadObject: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  /** True only when the person's file is confirmed absent (READ-3; unreadable is not absent). */
  personFileAbsent: (personId: string) => Promise<boolean>
}

/** `deferred`: the referrers of the merged-away ids are unknown or unreadable (READ-2). */
export type PersonMergeConvergenceResult = {
  deferred?: 'referrers-unknown'
  /** Objects whose references to a merged-away id the pass rewrote to the survivor. */
  rewritten?: number
}

export async function runPersonMergeConvergence(deps: PersonMergeConvergenceDeps): Promise<PersonMergeConvergenceResult> {
  const late = await rewriteStaleMergedReferences(deps)
  return { ...(late.deferred ? { deferred: late.deferred } : {}), ...(late.rewritten ? { rewritten: late.rewritten } : {}) }
}

/** How many merged-away ids one pass rewrites (the rest wait for the next reindex). */
const staleMergedBatchLimit = 100

/**
 * The convergent pass for references that arrive after a merge (another device saved a note,
 * task or project naming a merged-away id before it saw the merge): every object the read
 * model's object_refs lists as naming such an id (no live person holds it; a survivor exists)
 * is read from its file and rewritten to the survivor. Deterministic — the survivor is the
 * lowest one (as `personRedirects` answers) and updatedAt is kept — so every device writes the
 * same bytes and the sync merges cleanly. Fails closed (READ-2): when a referrer is unknown or
 * can't be read, nothing is rewritten and the next run retries; a merged id whose person file
 * exists again (READ-3) is left alone.
 */
async function rewriteStaleMergedReferences(deps: PersonMergeConvergenceDeps): Promise<{ rewritten: number; deferred?: 'referrers-unknown' }> {
  const stale = await deps.readModel.query('staleMergedPersonIds', { limit: staleMergedBatchLimit })
  if (stale.length === 0) return { rewritten: 0 }
  const redirects: Record<string, string> = {}
  for (const { mergedId, personId } of stale) {
    if (mergedId !== personId && await deps.personFileAbsent(mergedId)) redirects[mergedId] = personId
  }
  const mergedIds = Object.keys(redirects).sort(compareCodePoints)
  if (mergedIds.length === 0) return { rewritten: 0 }
  const referrers = await loadObjectReferrerObjects(deps.readModel, deps.loadObject, mergedIds)
  if (!referrers) return { rewritten: 0, deferred: 'referrers-unknown' }
  const mutations: SaveManyRequest['mutations'] = []
  for (const object of [...referrers].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const kind = objectKindForId(object.id)
    // updatedAt stays the object's own (stamp ''), so the write is the same on every device.
    const rewritten = rewriteReferences(object, redirects, '')
    if (!kind || rewritten === object) continue
    mutations.push(saveManySaveMutation(kind, rewritten, object, vaultPathForObject(kind, object.id)))
  }
  if (mutations.length === 0) return { rewritten: 0 }
  const report = await deps.saveManyObjectMutations({ source: 'orchestrator', mutations })
  throwIfMutationFailed(report, 'Unable to point references at the merged person.')
  return { rewritten: mutations.length }
}

/** The app's wiring of runPersonMergeConvergence for one mounted vault: fresh object
 *  reads through the repository. */
export async function runPersonMergeConvergenceForVault(
  vaultPath: string,
  readModel: ReadModelReader,
  d: {
    objectRepository: ObjectRepository
    saveManyObjectMutations: PersonMergeConvergenceDeps['saveManyObjectMutations']
  },
) {
  const result = await runPersonMergeConvergence({
    readModel,
    loadObject: async (kind: ObjectKind, id: string) => {
      d.objectRepository.invalidate(kind, id)
      return d.objectRepository.getObjectResult(kind, id)
    },
    saveManyObjectMutations: d.saveManyObjectMutations,
    personFileAbsent: async (personId) => (await readVaultFile(joinVaultPath(vaultPath, vaultPathForObject('person', personId)))).status === 'absent',
  })
  if (result.deferred) recordRuntimeDiagnostic({ category: 'vault', event: 'people_merge_convergence_deferred', details: { reasonCode: result.deferred } })
  if (result.rewritten) recordRuntimeDiagnostic({ category: 'vault', event: 'people_merged_references_rewritten', details: { objects: result.rewritten } })
  return result
}
