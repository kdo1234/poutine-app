/**
 * Collapsible sections under headings in the rendered note editor (N1; every chrome). The state
 * is view-only: it is never written to the note. Collapsing hides the editor's
 * block children after a heading with a generated stylesheet keyed by child
 * position, so the Lexical-owned DOM is never modified.
 */

export type NoteSectionHeading = {
  /** Position of the heading among the content's block children (0-based). */
  index: number
  level: number
  /** Stable key for the collapsed state (the heading's anchor id). */
  key: string
}

export type CollapsedSectionRange = { first: number; last: number }

export function collapsedSectionRanges(headings: readonly NoteSectionHeading[], childCount: number, collapsed: ReadonlySet<string>): CollapsedSectionRange[] {
  const ranges: CollapsedSectionRange[] = []
  const sorted = [...headings].sort((left, right) => left.index - right.index)
  for (const [position, heading] of sorted.entries()) {
    if (!collapsed.has(heading.key)) continue
    const next = sorted.slice(position + 1).find((candidate) => candidate.level <= heading.level)
    const first = heading.index + 1
    const last = (next ? next.index : childCount) - 1
    if (last < first) continue
    const previous = ranges[ranges.length - 1]
    if (previous && first <= previous.last + 1) {
      previous.last = Math.max(previous.last, last)
      continue
    }
    ranges.push({ first, last })
  }
  return ranges
}

export function collapsedSectionStylesheet(editorId: string, ranges: readonly CollapsedSectionRange[]): string {
  if (ranges.length === 0) return ''
  const scope = `.markdown-body-editor[data-note-editor-id="${editorId}"] .markdown-body-content`
  return `${ranges.map((range) => `${scope} > :nth-child(n+${range.first + 1}):nth-child(-n+${range.last + 1})`).join(',\n')} { display: none !important; }`
}
