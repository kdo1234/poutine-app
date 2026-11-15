/** Lowercase hex of `bytes`, two digits per byte (a digest's text form). */
export function bytesToHex(bytes: Iterable<number>): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
