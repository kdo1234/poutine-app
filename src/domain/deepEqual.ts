/**
 * UI-2: the one structural equality. Two values are equal when they hold the same data, whatever
 * the key order: arrays compare item by item, plain objects key by key, a `Date` by its time,
 * everything else with `Object.is`. A key whose value is `undefined` counts as absent, as it
 * does in JSON, so `{ a: 1, b: undefined }` equals `{ a: 1 }`. Class instances other than
 * `Date` are not walked: they are equal only when they are the same instance.
 */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime()
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => deepEqual(item, right[index]))
  }
  if (!isPlainObject(left) || !isPlainObject(right)) return false
  const leftKeys = definedKeys(left)
  return leftKeys.length === definedKeys(right).length && leftKeys.every((key) => deepEqual(left[key], right[key]))
}

function definedKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
