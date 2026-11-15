/**
 * Lower-case RFC 4648 base32 (alphabet `a–z2–7`, no `=` padding) — the one
 * encoder behind deterministic hash-derived ids (email-born person ids,
 * tracker-account person ids, tracker-mirror task ids). A trailing partial
 * group is emitted as one final character; id callers slice a prefix of a
 * SHA-256 digest's encoding (52 characters), so that character never
 * reaches an id.
 */
const base32Alphabet = 'abcdefghijklmnopqrstuvwxyz234567'

export function base32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      output += base32Alphabet[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) output += base32Alphabet[(value << (5 - bits)) & 31]
  return output
}
