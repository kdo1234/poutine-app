/**
 * Reference ids for the errors a user sees (OB3): `<boot tag>-<seq>`, both base36, short enough to
 * read out ("Ref 8k2f-14"). The id is logged with the error's event, so support can match what the
 * user saw to one log line. The renderer (src/services/runtimeDiagnostics.ts) and the main process
 * (electron/windowCrashHandlers.ts) each keep one sequence per launch.
 */
export function createErrorRefSequence(bootTag: string): () => string {
  let seq = 0
  return () => {
    seq += 1
    return `${bootTag}-${seq.toString(36)}`
  }
}

/** How a reference id reads in the UI. */
export function errorRefLabel(ref: string): string {
  return `Ref ${ref}`
}
