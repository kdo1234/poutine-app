import { deepEqual } from '../deepEqual'
import type { MirrorFieldName, MirrorFieldValues } from './mirrorTypes'
import { compareCodePoints } from '../compareCodePoints'

/**
 * Field-level three-way merge for the tracker mirror (rule:
 * different fields changed on both sides both apply; the same field changed
 * differently on both sides goes to the conflict inbox).
 *
 * Per field, with B = last-synced base, L = Poutine now, R = tracker now:
 *   L = R            → converged (or none when also = B); base becomes L
 *   no base, L ≠ R   → clash
 *   L = B, R ≠ B     → pull (Poutine takes R)
 *   R = B, L ≠ B     → push (tracker takes L)
 *   L ≠ B, R ≠ B     → clash (base unchanged until resolved)
 * `archived` never clashes: archiving wins (deletes archive, never lost).
 */
export type MirrorFieldDecision = 'none' | 'converged' | 'pull' | 'push' | 'clash'

type FieldValue = MirrorFieldValues[MirrorFieldName]

function normalized(value: FieldValue | null | undefined): unknown {
  if (value === undefined || value === null) return null
  if (Array.isArray(value)) return [...value].sort(compareCodePoints)
  return value
}

export function mirrorValuesEqual(a: FieldValue | null | undefined, b: FieldValue | null | undefined): boolean {
  return deepEqual(normalized(a), normalized(b))
}

export function decideMirrorField(field: MirrorFieldName, base: FieldValue | null | undefined, local: FieldValue | null | undefined, remote: FieldValue | null | undefined): MirrorFieldDecision {
  if (mirrorValuesEqual(local, remote)) return base !== undefined && mirrorValuesEqual(base, local) ? 'none' : 'converged'
  if (field === 'archived') return remote === true ? 'pull' : 'push'
  if (base === undefined) return 'clash'
  const localChanged = !mirrorValuesEqual(base, local)
  const remoteChanged = !mirrorValuesEqual(base, remote)
  if (localChanged && remoteChanged) return 'clash'
  return localChanged ? 'push' : 'pull'
}

export type MirrorMergeInput = {
  fields: readonly MirrorFieldName[]
  base: MirrorFieldValues
  local: MirrorFieldValues
  remote: MirrorFieldValues
}

export type MirrorMergeResult = {
  decisions: Partial<Record<MirrorFieldName, MirrorFieldDecision>>
  /** Values Poutine takes from the tracker. */
  localPatch: MirrorFieldValues
  /** Values the tracker takes from Poutine. */
  remotePatch: MirrorFieldValues
  clashes: MirrorFieldName[]
  /** The base once both patches are applied (clashed fields keep theirs). */
  nextBase: MirrorFieldValues
}

function setField(target: MirrorFieldValues, field: MirrorFieldName, value: FieldValue | null | undefined) {
  ;(target as Record<string, unknown>)[field] = value === undefined ? null : value
}

export function mergeMirrorFields(input: MirrorMergeInput): MirrorMergeResult {
  const result: MirrorMergeResult = { decisions: {}, localPatch: {}, remotePatch: {}, clashes: [], nextBase: { ...input.base } }
  for (const field of input.fields) {
    const local = input.local[field]
    const remote = input.remote[field]
    const decision = decideMirrorField(field, input.base[field], local, remote)
    result.decisions[field] = decision
    if (decision === 'pull') {
      setField(result.localPatch, field, remote)
      setField(result.nextBase, field, remote)
    } else if (decision === 'push') {
      setField(result.remotePatch, field, local)
      setField(result.nextBase, field, local)
    } else if (decision === 'converged') {
      setField(result.nextBase, field, local)
    } else if (decision === 'clash') {
      result.clashes.push(field)
    }
  }
  return result
}
