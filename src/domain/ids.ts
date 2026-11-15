import { isConfiguredObjectId, type CanonicalIdPrefix } from './objectStorage'
import { decomposeCompatibility } from './textFold'

export type IdPrefix = CanonicalIdPrefix | 'msg' | 'session' | 'usage'
export type RandomIdPrefix = IdPrefix

const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'
const idLength = 8
const randomIdPattern = /^[a-z]+_[a-z0-9]{8}$/

export function createShortId(prefix: RandomIdPrefix) {
  return `${prefix}_${randomSuffix()}`
}

/** True when `id` begins with `prefix` and an underscore. Callers do not spell the `prefix_` literal. */
export function idStartsWithPrefix(id: string, prefix: string): boolean {
  return id.startsWith(`${prefix}_`)
}

export function isShortId(value: string, prefix?: IdPrefix) {
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- prefix is a TypeScript-limited object id prefix.
  const pattern = prefix ? new RegExp(`^${prefix}_[a-z0-9]{${idLength}}$`) : randomIdPattern
  return pattern.test(value)
}

export function createProjectId() {
  return createShortId('project')
}

export function isPoutineId(value: string, prefix?: IdPrefix) {
  if (!prefix) return false
  // msg, session and usage are not object kinds. Every other prefix is a kind id, chat included.
  if (prefix === 'msg' || prefix === 'session' || prefix === 'usage') return isShortId(value, prefix)
  return isConfiguredObjectId(value, prefix)
}

const regexSpecial = /[\\^$.*+?()[\]{}|/-]/g

/**
 * `value` as an ASCII id part: trimmed, lowercased, accents dropped, every run of characters other
 * than ASCII letters, digits and `keep` replaced by `separator`, and separators trimmed from both
 * ends. The one ASCII-only fold (ascii-only-fold gate): ids, file names, branch and DOM ids stay
 * ASCII on purpose. Matching and search keys fold with `foldSearch` (src/domain/textFold.ts).
 */
export function asciiIdPart(value: string, separator: string, keep = ''): string {
  const kept = keep.replace(regexSpecial, '\\$&')
  const sep = separator.replace(regexSpecial, '\\$&')
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- built from escaped literal characters the caller passes.
  const outside = new RegExp(`[^a-z0-9${kept}]+`, 'g')
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- built from the escaped separator.
  const ends = sep ? new RegExp(`^(?:${sep})+|(?:${sep})+$`, 'g') : null
  const part = decomposeCompatibility(value.trim().toLowerCase())
    .replace(/[\u0300-\u036f]/g, '')
    .replace(outside, separator)
  return ends ? part.replace(ends, '') : part
}

/** The ID-safe form of `value` (lowercase ASCII letters, digits, `_`), or '' when nothing is left. */
export function idSafePartOrEmpty(value: string) {
  return asciiIdPart(value, '_')
}

export function idSafePart(value: string) {
  const objectId = idSafePartOrEmpty(value)
  if (!objectId) throw new Error('ID must contain at least one letter or number.')
  return objectId
}

function randomSuffix() {
  return randomIdText(idLength)
}

/**
 * `length` characters of `chars`, each uniform: crypto random bytes with rejection sampling, so a
 * byte past the last whole multiple of the alphabet size is redrawn (no modulo bias). Every random
 * id, request id and file-name token in the app comes from here or from {@link randomToken}.
 */
export function randomIdText(length: number, chars = alphabet): string {
  const limit = 256 - (256 % chars.length)
  let text = ''
  while (text.length < length) {
    const bytes = new Uint8Array(length - text.length + 8)
    globalThis.crypto.getRandomValues(bytes)
    for (const byte of bytes) {
      if (byte < limit && text.length < length) text += chars[byte % chars.length]
    }
  }
  return text
}

/**
 * A new chat id: `chat_<yymmdd>_<hhmmss>_<4 random base36>` (W5). The stamp keeps chats sorted by
 * creation; the random part keeps two windows or devices that mint one in the same second apart.
 */
export function createChatId(stamp: string) {
  return `chat_${stamp}_${randomIdText(4)}`
}
