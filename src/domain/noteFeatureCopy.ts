/** User-facing copy and the small note-body rules for live tables, find, counts, and clone (F7). */

export const noteCloneTitleSuffix = ' copy'

export const promoteWithSubItemsLabel = 'Promote with sub-items'

export const showChangesLabel = 'Show changes'

export const insertLiveTableLabel = 'Insert live table…'

/** Match count in the note find bar: "2 of 7", or "No matches". `index` is zero-based. */
export function noteFindCountCopy(index: number, count: number): string {
  if (count <= 0) return 'No matches'
  const shown = Math.min(count, Math.max(1, index + 1))
  return `${shown} of ${count}`
}

/**
 * Clone title suffix (NF12). Only a plain first line or a heading gains " copy".
 * An image, list, quote, fence, or empty first line stays exact (FR81).
 */
export function noteBodyWithCloneSuffix(body: string): string {
  const newline = body.indexOf('\n')
  const first = newline < 0 ? body : body.slice(0, newline)
  const rest = newline < 0 ? '' : body.slice(newline)
  const heading = /^(#{1,6}\s+)(\S.*)$/u.exec(first)
  if (heading) return `${heading[1]}${heading[2]}${noteCloneTitleSuffix}${rest}`
  if (!first.trim()) return body
  if (/^(?:[-*+]\s|\d+[.)]\s|>|```|~~~|!\[|\[!\[|\|)/u.test(first)) return body
  if (first.startsWith('<')) return body
  return `${first}${noteCloneTitleSuffix}${rest}`
}
