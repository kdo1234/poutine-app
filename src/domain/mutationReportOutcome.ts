/**
 * Whether a mutation report's writes all landed (Z4): ONE predicate for every caller, re-exported
 * by its owner src/app/objectMutationCoordinator.ts (it lives here so domain modules can read a
 * report too). A report fails when an entry failed or when objects were left unreconciled (a
 * report can be `ok: false` with no failed entry).
 */
/** A failed write: its message, the object path, and the error's code (an errno such as ENOSPC) when it had one. */
export type MutationFailure = { message: string; path?: string; code?: string }

export type MutationReportOutcome = { ok: boolean; failed: readonly { error?: MutationFailure }[]; unreconciledObjectIds: readonly string[] }

export function mutationSucceeded(report: MutationReportOutcome): boolean {
  return report.ok && report.failed.length === 0 && report.unreconciledObjectIds.length === 0
}

/** Why a report did not succeed (its first failed entry's error, else `fallback` or the unreconciled objects), or null. */
export function mutationFailure(report: MutationReportOutcome, fallback?: string): MutationFailure | null {
  if (mutationSucceeded(report)) return null
  const error = report.failed.find((entry) => entry.error)?.error
  if (error) return { message: error.message, ...(error.path ? { path: error.path } : {}), ...(error.code ? { code: error.code } : {}) }
  return { message: fallback ?? `The change was not saved: ${report.unreconciledObjectIds.join(', ') || 'a write failed'}.` }
}

/** Throws the report's failure (mutationFailure): for a caller that only needs "saved or throw". */
export function throwIfMutationFailed(report: MutationReportOutcome, fallback?: string): void {
  const failure = mutationFailure(report, fallback)
  if (failure) throw Object.assign(new Error(failure.message), failure.code ? { code: failure.code } : {})
}
