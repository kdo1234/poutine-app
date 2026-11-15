import { foldNameForComparison } from './textFold'

/**
 * The comparison key for "same name" checks (duplicate project names, a typed
 * reference label naming an object). The fold itself is `foldNameForComparison`
 * in `textFold.ts` (N7): trimmed, NFKC, then Unicode case fold. The read model
 * stores that fold of every title (`title_fold`) so SQL and JS agree.
 */
export { foldNameForComparison }

export function sameFoldedName(left: string, right: string): boolean {
  return foldNameForComparison(left) === foldNameForComparison(right)
}
