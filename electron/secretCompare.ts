import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Whether a presented secret (a bearer, bridge or pairing token) equals the expected one, in
 * constant time (CH3). Both sides are hashed first, so neither the content nor the length of
 * the expected secret leaks through timing. An empty expected secret matches nothing.
 */
export function secretsMatch(presented: string, expected: string): boolean {
  if (!expected) return false
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()
  return timingSafeEqual(digest(presented), digest(expected))
}
