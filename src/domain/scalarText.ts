/** The text of a scalar value read from untyped data (YAML, JSON, model output, drafts):
 *  a string as is, a finite number or a boolean as written, anything else (an object, an
 *  array, null) as "". Never an object's "[object Object]" (W3, no-base-to-string). */
export function scalarText(value: unknown): string {
  if (typeof value === 'string') return value
  if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}
