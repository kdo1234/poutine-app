/**
 * 32-bit FNV-1a over UTF-16 code units — the one small, synchronous,
 * non-cryptographic string hash used for change detection (content and
 * source hashes), stable path-derived ids and shuffle seeds. Callers pick the
 * rendering; the hash itself is defined only here. (`contentRevision.ts` is a
 * separate 64-bit variant with its own format.)
 */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** `fnv1a32` as 8 lower-case hex digits. */
export function fnv1a32Hex(text: string): string {
  return fnv1a32(text).toString(16).padStart(8, '0')
}
