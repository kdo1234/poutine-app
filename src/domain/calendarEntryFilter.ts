/**
 * Filters calendar entries for the date page by a free-text query. Matching is
 * case-insensitive and tests the entry title and meta line. An empty or
 * whitespace-only query returns the original list unchanged.
 *
 * The generic structural constraint keeps this helper decoupled from the full
 * CalendarEntry shape so it can be reused for any title/meta-bearing record.
 */
export function filterCalendarEntries<T extends { title: string; meta?: string }>(
  entries: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...entries]
  return entries.filter((entry) => `${entry.title} ${entry.meta ?? ''}`.toLowerCase().includes(needle))
}
