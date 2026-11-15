/**
 * A module or instance cache with a size bound (Y13): reading or writing a key makes it the
 * newest, and a write past `maxEntries` evicts the least recently used entry. `invalidate`
 * drops one key, `clear` every key. Use it for any cache keyed by data the user controls (a
 * vault root, a chat, an expression), so a long session cannot grow it without end.
 */
export interface BoundedCache<K, V> {
  get(key: K): V | undefined
  set(key: K, value: V): void
  invalidate(key: K): boolean
  clear(): void
  size(): number
}

export function boundedCache<K, V>(maxEntries: number): BoundedCache<K, V> {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new RangeError(`A bounded cache needs a positive whole size, not ${maxEntries}.`)
  const entries = new Map<K, V>()
  return {
    get(key) {
      if (!entries.has(key)) return undefined
      const value = entries.get(key) as V
      entries.delete(key)
      entries.set(key, value)
      return value
    },
    set(key, value) {
      entries.delete(key)
      entries.set(key, value)
      for (const oldest of entries.keys()) {
        if (entries.size <= maxEntries) break
        entries.delete(oldest)
      }
    },
    invalidate: (key) => entries.delete(key),
    clear: () => entries.clear(),
    size: () => entries.size,
  }
}

/**
 * Drop the oldest inserted key until `map` holds at most `maxEntries` (Y13). A caller that
 * also looks up and iterates the map keeps the `Map`; every other cache is `boundedCache`.
 */
export function evictToSize<K, V>(map: Map<K, V>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) return
    map.delete(oldest)
  }
}

/** `create` run once per key (until `maxEntries` newer keys push it out): the cache lives here, outside a React render. */
export function memoizeByKey<K, V>(create: (key: K) => V, maxEntries: number): (key: K) => V {
  const cache = boundedCache<K, V>(maxEntries)
  return (key) => {
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const created = create(key)
    cache.set(key, created)
    return created
  }
}
