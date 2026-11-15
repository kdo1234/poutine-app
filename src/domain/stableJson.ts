import { compareCodePoints } from './compareCodePoints.ts'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!isPlainObject(value)) return value
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort(compareCodePoints)) sorted[key] = canonicalize(value[key])
  return sorted
}

/**
 * `value` as JSON with object keys sorted at every depth, so two values that serialize to the same
 * JSON compare equal whatever their key order. Like `JSON.stringify`, an `undefined` property is
 * left out (an object built in memory and the same object read back from its file compare equal)
 * and an `undefined` array item is `null`; a top-level `undefined` is `'null'`. This is the one
 * canonical text for hashes, cache keys, change checks and write-approval snapshots.
 */
export function stableJsonValue(value: unknown): string {
  return JSON.stringify(canonicalize(value)) ?? 'null'
}
