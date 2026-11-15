import { compareCodePoints } from './compareCodePoints.ts'

/** The distinct values in code-point order, so ids sort the same in every locale and on every platform. */
export function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodePoints)
}
