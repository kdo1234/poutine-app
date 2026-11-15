export function unknownScalarText(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (typeof value === 'symbol') return value.description ? `Symbol(${value.description})` : 'Symbol()'
  if (typeof value === 'function') return value.name ? `[function:${value.name}]` : '[function]'
  return fallback
}

export function unknownErrorMessage(error: unknown, fallback = 'Unknown error.'): string {
  if (error instanceof Error) return error.message || error.name || fallback
  return unknownScalarText(error, fallback)
}

/** A non-null, non-array object — the shape check for parsed JSON/YAML/IPC values. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A string as given (not trimmed), or '' for anything else. One rule on Mac and iOS: a caller
 * that wants an id without surrounding space trims it where it uses it.
 */
export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** An array whose every item is a string (an empty array is one). */
export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** An array, with items left unknown. `Array.isArray` alone types them as `any`. */
export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/** A number that is not NaN or an infinity. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A thenable: a promise or anything awaitable like one. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | null | undefined)?.then === 'function'
}
