/**
 * Edit distance in Unicode code points (one owner). A name or a slash word that
 * contains a character outside the BMP is one step, not two UTF-16 units.
 */
export function levenshteinDistance(left: string, right: string): number {
  return sequenceEditDistance(Array.from(left), Array.from(right))
}

/** Edit distance between two sequences (insert, delete, substitute one item), items compared with `===`. */
export function sequenceEditDistance<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row]
    for (let column = 1; column <= b.length; column += 1) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1
      current[column] = Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, (previous[column - 1] ?? 0) + cost)
    }
    previous = current
  }
  return previous[b.length] ?? 0
}
