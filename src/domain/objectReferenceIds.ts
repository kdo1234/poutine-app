/** Reference ids trimmed, de-duplicated and in first-seen order (no imports: objectSchemas uses it). */
export function uniqueObjectReferenceIds(ids: readonly unknown[]) {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const value of ids) {
    const id = String(value).trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  return unique
}
