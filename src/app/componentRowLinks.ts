/**
 * "Install…" on a feature (Agent runtime, an MLX chat model, the transcription
 * picker) opens its rows in Settings -> Components: the pane selects them and
 * scrolls the first into view. A request made before the pane mounts waits for it.
 */
type Listener = (ids: string[]) => void

const listeners = new Set<Listener>()
let pending: string[] | null = null

export function openComponentRows(ids: readonly string[]): void {
  const request = [...ids]
  if (!listeners.size) {
    pending = request
    return
  }
  for (const listener of listeners) listener(request)
}

/** The pane's subscription; a waiting request is delivered at once. */
export function subscribeComponentRowRequests(listener: Listener): () => void {
  listeners.add(listener)
  if (pending) {
    const request = pending
    pending = null
    listener(request)
  }
  return () => {
    listeners.delete(listener)
  }
}

/** The DOM id of a component's row (what the pane scrolls to). */
export function componentRowElementId(id: string): string {
  return `component-row-${id}`
}
