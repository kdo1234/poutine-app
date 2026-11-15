import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { recordObjectBase } from './vaultObjectBaseRevisions'
import { readExistingVaultText } from './vaultSaveBoundary'
import { joinVaultPath } from '../domain/vaultPathIdentity'

/**
 * Field-level patch for system bookkeeping (e.g. a task's `recurrenceSuccessorDate`).
 *
 * Never build a save from a read-model row: list rows carry only `list` fields,
 * so writing one back would erase every other field. Instead the patch is
 * applied to the object as it is on disk now, and that disk text is recorded
 * as the save boundary's base — a change landing between this read and the
 * write is three-way merged instead of overwritten. `updatedAt` is left alone
 * unless the patch sets it.
 *
 * A patch that depends on the object (`(current) => fields`) is computed from that disk
 * read, never from an earlier one: a change that landed after the caller last read the file
 * decides it (S27: the scheduler skips a lapsed occurrence only while the file still holds
 * it unfinished, so a completion made meanwhile is never overwritten).
 */
export type VaultObjectPatch = Readonly<Record<string, unknown>> | ((current: WorkspaceObject) => Readonly<Record<string, unknown>>)

/** The fields `patch` sets on `current`. */
export function vaultObjectPatchFields(current: WorkspaceObject, patch: VaultObjectPatch): Readonly<Record<string, unknown>> {
  return typeof patch === 'function' ? patch(current) : patch
}

export async function patchedObjectFromDisk(
  root: string,
  kind: ObjectKind,
  id: string,
  patch: VaultObjectPatch,
): Promise<{ previous: WorkspaceObject; next: WorkspaceObject } | null> {
  const path = joinVaultPath(root, vaultPathForObject(kind, id))
  const text = await readExistingVaultText(path)
  if (text === null) return null
  const previous = parseWorkspaceObjectForKind(text, kind)
  recordObjectBase(path, text)
  return { previous, next: { ...previous, ...vaultObjectPatchFields(previous, patch) } }
}
