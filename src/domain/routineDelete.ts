import { missingObjectLabel } from './liveObjectLabel'

/* A pinned run kept after its routine is deleted (R20) reads Missing. Derived, not stored (STORE-6). */

/**
 * The routine's name on a run. `pending` means the read model has not answered: use `knownName`
 * and do not claim the routine is gone. A finished read with no row is Missing.
 */
export function routineRunRoutineLabel(input: {
  routineId: string | undefined
  pending: boolean
  resolvedName: string | null
  knownName?: string
}): string {
  const id = input.routineId?.trim() ?? ''
  if (!id) return ''
  if (input.pending) return input.knownName?.trim() || ''
  if (input.resolvedName === null) return missingObjectLabel
  return input.resolvedName.trim() || missingObjectLabel
}

/** The list-row label for a run's routine. A preview that does not exist is a deleted routine. */
export function reportRoutineMetaLabel(
  routineId: string | undefined,
  schedule: { name: string; exists: boolean } | undefined,
): string | undefined {
  if (!routineId) return undefined
  if (!schedule?.exists) return missingObjectLabel
  return schedule.name.trim() || missingObjectLabel
}
