/**
 * Test helper for `noUncheckedIndexedAccess`: reads an element a test expects to exist and throws a
 * named error when it is missing, so the test fails loudly instead of carrying `undefined` forward.
 */
class MissingElementError extends Error {
  override readonly name = 'MissingElementError';
}

export function at<T>(list: ArrayLike<T>, index: number): T;
export function at<T>(record: Readonly<Record<string, T>>, key: string): T;
export function at(source: unknown, key: number | string): unknown {
  const value = (source as Record<string | number, unknown> | null | undefined)?.[key];
  if (value === undefined) {
    throw new MissingElementError(`expected an element at ${JSON.stringify(key)} but there is none`);
  }
  return value;
}

/** A value a test expects to be present (a lookup that may legitimately return `undefined`): throws a named error when it is not. */
export function present<T>(value: T | null | undefined, what = 'value'): T {
  if (value === undefined || value === null) throw new MissingElementError(`expected ${what} to be present`);
  return value;
}
