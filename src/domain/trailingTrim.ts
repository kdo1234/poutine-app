/**
 * Linear-time trailing trims. `value.replace(/x+$/, '')` retries from every run
 * start and goes quadratic on a long run of `x` that does not end the string;
 * these scan once from the end instead.
 */

/** Drop every trailing `char` (one UTF-16 unit). Same result as `replace(/c+$/u, '')`. */
export function trimTrailingChar(value: string, char: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === char) end -= 1
  return end === value.length ? value : value.slice(0, end)
}

/** Drop trailing `/` characters. */
export function trimTrailingSlashes(value: string): string {
  return trimTrailingChar(value, '/')
}

/** Drop trailing whitespace; `\s` and `trimEnd` cover the same code points. */
export function trimTrailingWhitespace(value: string): string {
  return value.trimEnd()
}

/** Drop leading `/` characters. */
export function trimLeadingSlashes(value: string): string {
  let start = 0
  while (start < value.length && value[start] === '/') start += 1
  return start === 0 ? value : value.slice(start)
}

/** Drop trailing characters that appear in `chars` (single UTF-16 units). */
export function trimTrailingAny(value: string, chars: string): string {
  let end = value.length
  while (end > 0 && chars.includes(value[end - 1] ?? '')) end -= 1
  return end === value.length ? value : value.slice(0, end)
}

/** Drop leading characters that appear in `chars` (single UTF-16 units). */
export function trimLeadingAny(value: string, chars: string): string {
  let start = 0
  while (start < value.length && chars.includes(value[start] ?? '')) start += 1
  return start === 0 ? value : value.slice(start)
}

const LINE_TERMINATORS = '\n\r  '

/**
 * Index of the first `chars` character that no line terminator follows, or -1.
 * This is where `/[chars].*$/` (no `s` or `m` flag, `.` stops at a terminator) matches.
 */
function lineTailStart(value: string, chars: string): number {
  let lastTerminator = -1
  for (let i = value.length - 1; i >= 0; i -= 1) {
    if (LINE_TERMINATORS.includes(value[i] ?? '')) { lastTerminator = i; break }
  }
  for (let i = lastTerminator + 1; i < value.length; i += 1) {
    if (chars.includes(value[i] ?? '')) return i
  }
  return -1
}

/** `value.replace(/[chars].*$/, '')`. */
export function stripLineTail(value: string, chars: string): string {
  const at = lineTailStart(value, chars)
  return at < 0 ? value : value.slice(0, at)
}

/** `value.replace(/(^|\s)#.*$/, '')`: a `#` comment that starts the text or follows whitespace. */
export function stripHashComment(value: string): string {
  const base = lineTailStart(value, '#')
  for (let i = base; i >= 0 && i < value.length; i += 1) {
    if (value[i] !== '#') continue
    if (i === 0) return ''
    if (/\s/u.test(value[i - 1] ?? '')) return value.slice(0, i - 1)
  }
  return value
}

/** `value.replace(/[,;]\s*$/u, '')`: drop one final `,` or `;` and the whitespace after it. */
export function stripTrailingCommaOrSemicolon(value: string): string {
  const trimmed = value.trimEnd()
  const last = trimmed[trimmed.length - 1]
  return last === ',' || last === ';' ? trimmed.slice(0, -1) : value
}

/**
 * `value.replace(/\s+SUFFIX$/i, '')` for an ASCII `suffix`: drop the suffix at the end and
 * the whitespace run before it, only when at least one whitespace character precedes it.
 */
export function stripSpacedSuffix(value: string, suffix: string): string {
  if (value.length <= suffix.length || value.slice(-suffix.length).toLowerCase() !== suffix.toLowerCase()) return value
  const head = value.slice(0, -suffix.length)
  const trimmed = head.trimEnd()
  return trimmed.length < head.length ? trimmed : value
}
