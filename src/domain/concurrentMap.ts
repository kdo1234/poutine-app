/**
 * `fn` over every item with at most `limit` calls in flight, results in item order: a bounded
 * `Promise.all` for file-system fan-out (a whole-vault stat walk, PF15). A rejection rejects the
 * whole map once the calls in flight settle; no new call starts after it.
 */
export async function mapConcurrent<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const pending = items.entries()
  let failed = false
  async function worker() {
    while (!failed) {
      const step = pending.next()
      if (step.done) return
      const [index, item] = step.value
      try {
        results[index] = await fn(item, index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return results
}
