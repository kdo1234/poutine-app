import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/** The learn link checkers' on-disk cache: a JSON object by key. A missing or unreadable file starts empty. */
export function loadJsonCache(path) {
  if (!existsSync(path)) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // best-effort: a cache that cannot be read starts empty
    return {}
  }
}

/** Writes the cache with its keys sorted, so a rerun leaves an unchanged cache byte-identical. */
export function saveJsonCache(path, cache) {
  const sorted = Object.fromEntries(Object.keys(cache).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).map((key) => [key, cache[key]]))
  writeFileSync(path, JSON.stringify(sorted, null, 2) + '\n')
}
