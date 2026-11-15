import { isRecord } from './unknownText.ts'

/**
 * The one JSON decode at a trust boundary (W7a). `guard` accepts the value;
 * a bad body or a value the guard refuses is a result, not a cast.
 */
export type JsonDecodeResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'invalid-json'; cause: unknown }
  | { ok: false; reason: 'invalid-shape' }

export function decodeJson<T>(raw: string, guard: (value: unknown) => value is T): JsonDecodeResult<T> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ok: false, reason: 'invalid-json', cause: error }
  }
  return guard(parsed) ? { ok: true, value: parsed } : { ok: false, reason: 'invalid-shape' }
}

export function decodeJsonRecord(raw: string): JsonDecodeResult<Record<string, unknown>> {
  return decodeJson(raw, isRecord)
}

/**
 * `Partial<T>` for a parsed record whose fields the reader checks one by one: the guard only
 * refuses what is not an object (null, an array, a scalar). Use `decodeJsonOrThrow(raw, isPartialRecord<T>)`.
 */
export function isPartialRecord<T extends object>(value: unknown): value is Partial<T> {
  return isRecord(value)
}

type Check<T> = (value: unknown) => value is T

export const isString: Check<string> = (value): value is string => typeof value === 'string'
export const isNumber: Check<number> = (value): value is number => typeof value === 'number' && Number.isFinite(value)
export const isBoolean: Check<boolean> = (value): value is boolean => typeof value === 'boolean'

export function isOptional<T>(check: Check<T>): Check<T | undefined> {
  return (value): value is T | undefined => value === undefined || check(value)
}

/** An object whose every listed field passes its check (extra fields stay). A per-site guard is one `isShape<T>({...})`. */
export function isShape<T extends object>(checks: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  const entries = Object.entries<Check<unknown>>(checks)
  return (value): value is T => isRecord(value) && entries.every(([key, check]) => check(value[key]))
}

export function isOneOf<T extends string>(...values: readonly T[]): Check<T> {
  return (value): value is T => values.some((candidate) => candidate === value)
}

/**
 * The container check for a typed payload whose receiver reads each field defensively (it validates, or
 * every field is optional). Refuses null, arrays and scalars; says nothing about the fields.
 */
export function isRecordAs<T extends object>(value: unknown): value is T {
  return isRecord(value)
}

/** A parsed record with a string `type` tag; the handler that dispatches on the tag checks the payload. */
export function isTaggedRecord<T extends { type: string }>(value: unknown): value is T {
  return isRecord(value) && typeof value.type === 'string'
}

/** A parsed array whose every element passes `guard`. */
export function isArrayOf<T>(guard: Check<T>): Check<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(guard)
}

export { isStringArray } from './unknownText.ts'

/**
 * The decode for a site that already sits in a try or lets a bad body throw: the same
 * `decodeJson` with the guard, and a thrown SyntaxError (bad JSON) or TypeError (wrong shape).
 */
export function decodeJsonOrThrow<T>(raw: string, guard: (value: unknown) => value is T): T {
  const decoded = decodeJson(raw, guard)
  if (decoded.ok) return decoded.value
  if (decoded.reason === 'invalid-json') throw new SyntaxError('Invalid JSON', { cause: decoded.cause })
  throw new TypeError('Unexpected JSON shape')
}
