import { canonicalJson } from '../domain/objectThreeWayMerge'

/** A value in the shared vectors' JSON form (shared/contracts/**): what the JSON crossing hands
 *  Swift, a TOML date (`Date`) as its text, then canonicalJson. The engine's own canonicalJson
 *  keeps a date's type; a vector's `expected` JSON can't, so its type is pinned by the vector's
 *  `rendered` bytes or a typed check beside it. */
export function contractJson(value: unknown): string {
  return value === undefined ? canonicalJson(value) : canonicalJson(JSON.parse(JSON.stringify(value)))
}
