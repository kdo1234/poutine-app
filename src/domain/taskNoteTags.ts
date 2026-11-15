/**
 * Tags on tasks and notes (docs/quick-add-design.md, unit 4): case-insensitive, so a tag is
 * stored in lower case, once, without its `#`. Card tags use the same list.
 */
export function normalizedTags(values: readonly unknown[] | undefined): string[] {
  const tags: string[] = []
  for (const value of values ?? []) {
    if (typeof value !== 'string') continue
    const tag = value.trim().replace(/^#+/u, '').toLowerCase()
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

/** `tags` in a record patch: the normalized list, or nothing when it is empty (the field is optional). */
export function tagsPatch(values: readonly unknown[] | undefined): { tags?: string[] } {
  const tags = normalizedTags(values)
  return tags.length > 0 ? { tags } : {}
}
