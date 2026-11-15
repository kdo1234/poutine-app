/**
 * One shared load for a chunk (UI-2). Callers share the in-flight promise, and a
 * success stays cached. A rejection clears the memo so the next call tries again:
 * a failed import must not stick until restart.
 */
export function lazyModule<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => {
    if (pending) return pending
    const loading = load()
    // A failed load is forgotten, so the next call tries again.
    const settle = async () => {
      try {
        return await loading
      } catch (error) {
        pending = null
        throw error
      }
    }
    pending = settle()
    return pending
  }
}
