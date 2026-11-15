import { fnv1a32Hex } from './fnv1a'

export function markdownContentHash(value: string) {
  return fnv1a32Hex(value)
}
