import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { awaitDeviceIndexWrites } from '../services/deviceIndexService'
import type { ObjectHydrationResult } from '../services/objectRepository'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { ObjectReferrer } from '../services/readModel/objectRefs'
import { logRuntimeError } from '../services/logger'

/** Loads every object that references any of `ids`; null when the index can't say who they are or one can't be read. */
export type LoadObjectReferrers = (ids: readonly string[]) => Promise<WorkspaceObject[] | null>

/**
 * Every vault object that references any of `ids` (the read model's generic
 * object_refs index: reference fields, id lists, nested rows, markdown links —
 * any kind), read fresh from its file, the objects in `ids` themselves left
 * out. `null` when the read model cannot answer (no index, a failing query),
 * or when a referrer's file can't be loaded (unreadable, invalid): callers that
 * rewrite references refuse to run instead of leaving dangling ids in
 * referrers they skipped (READ-2: fail closed). Only a referrer the repository
 * reports `missing` (no such object any more) is left out.
 */
export async function loadObjectReferrerObjects(
  readModel: ReadModelReader | null | undefined,
  loadObject: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>,
  ids: readonly string[],
): Promise<WorkspaceObject[] | null> {
  if (!readModel) return null
  let rows: ObjectReferrer[]
  try {
    rows = await readModel.query('objectReferrers', { ids })
  } catch (error) {
    logRuntimeError('index.referrers_query_failed', error)
    return null
  }
  const excluded = new Set(ids)
  let results: ObjectHydrationResult[]
  try {
    results = await Promise.all(rows.filter((row) => !excluded.has(row.id)).map((row) => loadObject(row.kind as ObjectKind, row.id)))
  } catch (error) {
    logRuntimeError('vault.referrer_load_failed', error)
    return null
  }
  if (results.some((result) => result.status === 'error')) return null
  return results.flatMap((result) => (result.status === 'loaded' ? [result.object] : []))
}

/**
 * `loadObjectReferrerObjects` after the window's pending edits are saved and written and the
 * index holds them (`settle` false: it can't confirm), so a merge rewrites the referrers as they are now.
 */
export async function loadSettledReferrerObjects(
  settle: () => Promise<boolean>,
  readModel: ReadModelReader | null | undefined,
  loadObject: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>,
  ids: readonly string[],
): Promise<WorkspaceObject[] | null> {
  if (!(await settle())) return null
  return loadObjectReferrerObjects(readModel, loadObject, ids)
}

/** Message for a merge that can't run because its referrers can't be found or read. */

/** A merge reads its referrers after pending edits are saved and written and the index holds them. */
export async function settleWritesForReferrers(deps: { saveAllDirty: () => Promise<unknown>; flushVaultWrites: () => Promise<unknown>; vaultPath: string }): Promise<boolean> {
  await deps.saveAllDirty()
  await deps.flushVaultWrites()
  return awaitDeviceIndexWrites(deps.vaultPath)
}
