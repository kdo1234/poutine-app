/**
 * Transcription runs in flight, each with the Settings -> Components rows it runs on. Removing or
 * replacing a component stops (aborts the commands of) only the runs that use that component.
 */
export function createTranscriptRunRegistry() {
  const runs = new Map<AbortController, readonly string[]>()
  return {
    /** A new run on these component ids; call `finish` when it ends. */
    start(componentIds: readonly string[]) {
      const run = new AbortController()
      runs.set(run, componentIds)
      return { signal: run.signal, finish: () => runs.delete(run) }
    },
    /** Abort the runs that use `componentId`; the other runs keep going. */
    stopUsing(componentId: string) {
      for (const [run, ids] of runs) if (ids.includes(componentId)) run.abort()
    },
  }
}
