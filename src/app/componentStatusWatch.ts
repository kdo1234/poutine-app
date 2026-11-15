/**
 * The load/cleanup shape the three component status hooks share (useComponentFeatureStatus,
 * useComponentSources, useComponentsPane): read a status now and again on every change `subscribe`
 * reports, keep the last status when a read fails, apply an answer only while the watch is live.
 * `read` returns undefined when the host has nothing to read. The returned function stops the watch.
 */
export function watchComponentStatus<T>(
  read: () => Promise<T> | undefined,
  apply: (next: T) => void,
  subscribe?: (refresh: () => void) => (() => void) | undefined,
): () => void {
  let live = true
  const refresh = () => {
    const pending = read()
    if (pending === undefined) return
    void (async () => {
      let next: T
      try {
        next = await pending
      } catch {
        // best-effort: a failed component refresh keeps the last status
        return
      }
      if (live) apply(next)
    })()
  }
  refresh()
  const unsubscribe = subscribe?.(refresh)
  return () => {
    live = false
    unsubscribe?.()
  }
}
