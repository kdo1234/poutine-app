// A gate step that fails because its tool could not do the work (Semgrep timed out or did not start) is
// an infrastructure failure, not a finding in the change. The step exits with this code (EX_TEMPFAIL, 75).
// The gate still fails, and says so, but the independent slow steps (vitest) keep running: their result
// is worth having when only the scanner starved, and a rerun then needs only the scan.
export const infrastructureExitCode = 75

/** A step result that is an infrastructure failure. */
export function isInfrastructureFailure(result) {
  return result?.code === infrastructureExitCode
}
