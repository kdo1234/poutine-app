import { trimTrailingChar } from '../../../domain/trailingTrim'
/**
 * The device index's wire format for read results (src/services/deviceIndex/protocol.ts
 * re-exports it; the window's transports unpack with it). No dependencies.
 *
 * Over a MessagePort (desktop) the packed value travels by structured clone. As JSON text (the
 * iOS owner's `poutine-index:` scheme answers, the browser harness's fetch endpoint) two
 * values structured clone keeps but JSON does not are marked: `undefined` as
 * `{ __poutineUndefined: 1 }` and a `Uint8Array` as `{ __poutineBytes: base64 }`;
 * `unpackIndexValue` restores both.
 */

const packedMarker = '__poutinePacked'
const undefinedMarker = '__poutineUndefined'
const bytesMarker = '__poutineBytes'
const minPackedRows = 16

type Packed = { [packedMarker]: 1; columns: string[]; rows: unknown[][] }

/**
 * Sets `key` as an own data property (SEC-1): `out[key] = …` with `__proto__` would set the
 * object's prototype, so a hostile answer could give every field of a row a value of its choice.
 */
function setOwn(out: Record<string, unknown>, key: string, value: unknown) {
  if (key === '__proto__') Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
  else out[key] = value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value) as unknown
  return prototype === Object.prototype || prototype === null
}

/**
 * A read result for the wire: an array of 16+ plain objects that all have the same keys
 * becomes `{ columns, rows }` (row values packed in turn), so a page of rows does not repeat
 * every key per row. `unpackIndexValue` restores it exactly (`undefined` values included).
 */
export function packIndexValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length >= minPackedRows && value.every(isPlainObject)) {
      const columns = Object.keys(value[0] ?? {})
      const sameShape = value.every((row) => {
        const keys = Object.keys(row)
        return keys.length === columns.length && keys.every((key, index) => key === columns[index])
      })
      if (sameShape) return { [packedMarker]: 1, columns, rows: value.map((row) => columns.map((column) => packIndexValue(row[column]))) } satisfies Packed
    }
    return value.map(packIndexValue)
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) setOwn(out, key, packIndexValue(entry))
    return out
  }
  return value
}

export function unpackIndexValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unpackIndexValue)
  if (isPlainObject(value)) {
    if (value[undefinedMarker] === 1) return undefined
    if (typeof value[bytesMarker] === 'string') return bytesFromBase64(value[bytesMarker])
    if (value[packedMarker] === 1 && Array.isArray(value.columns) && Array.isArray(value.rows)) {
      const columns = value.columns as string[]
      return (value.rows as unknown[][]).map((row) => {
        const out: Record<string, unknown> = {}
        columns.forEach((column, index) => { setOwn(out, String(column), unpackIndexValue(row[index])) })
        return out
      })
    }
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) setOwn(out, key, unpackIndexValue(entry))
    return out
  }
  return value
}

/** A packed value as JSON text (undefined and bytes marked; see above). */
export function indexValueJson(value: unknown): string {
  return JSON.stringify(value, function replace(this: unknown, _key: string, entry: unknown) {
    if (entry === undefined) return { [undefinedMarker]: 1 }
    if (entry instanceof Uint8Array || Object.prototype.toString.call(entry) === '[object Uint8Array]') return { [bytesMarker]: base64FromBytes(entry as Uint8Array) }
    return entry
  }) ?? 'null'
}

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const base64Lookup = (() => {
  const lookup = new Uint8Array(128)
  for (let index = 0; index < base64Alphabet.length; index += 1) lookup[base64Alphabet.charCodeAt(index)] = index
  return lookup
})()

/** Base64 of `bytes` (no `btoa`: JavaScriptCore contexts have none). */
export function base64FromBytes(bytes: Uint8Array): string {
  let out = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0
    const b = index + 1 < bytes.length ? bytes[index + 1] ?? 0 : 0
    const c = index + 2 < bytes.length ? bytes[index + 2] ?? 0 : 0
    const char = (sextet: number) => base64Alphabet[sextet] ?? ''
    out += char(a >> 2) + char(((a & 3) << 4) | (b >> 4))
    out += index + 1 < bytes.length ? char(((b & 15) << 2) | (c >> 6)) : '='
    out += index + 2 < bytes.length ? char(c & 63) : '='
  }
  return out
}

export function bytesFromBase64(text: string): Uint8Array {
  const clean = trimTrailingChar(text, '=')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let byte = 0
  for (let index = 0; index < clean.length; index += 4) {
    const a = base64Lookup[clean.charCodeAt(index)] ?? 0
    const b = base64Lookup[clean.charCodeAt(index + 1)] ?? 0
    const c = index + 2 < clean.length ? base64Lookup[clean.charCodeAt(index + 2)] ?? 0 : 0
    const d = index + 3 < clean.length ? base64Lookup[clean.charCodeAt(index + 3)] ?? 0 : 0
    out[byte++] = (a << 2) | (b >> 4)
    if (index + 2 < clean.length) out[byte++] = ((b & 15) << 4) | (c >> 2)
    if (index + 3 < clean.length) out[byte++] = ((c & 3) << 6) | d
  }
  return out
}
