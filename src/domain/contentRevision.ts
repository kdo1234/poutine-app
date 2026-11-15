/**
 * Content revision for compare-before-write (vault save boundary). A fast,
 * synchronous, dependency-free 64-bit FNV-1a over UTF-16 code units plus the
 * length — shared by the renderer and the Electron main process so both sides
 * compute the same revision for the same file text. Change detection only; not
 * a security hash.
 */
export function contentRevision(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ 0x5bd1e995
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 16777619)
    h2 = Math.imul(h2 ^ code, 2246822519)
  }
  return `${text.length.toString(36)}-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}
