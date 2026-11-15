/** Clamp `value` into `[min, max]`. An inverted range clamps to `min`. */
export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}
