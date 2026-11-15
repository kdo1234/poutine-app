/**
 * What a routine's run history row says about a run's body (B14): a one-line diff against the
 * previous run ("2 new, 1 done") and, for a failed run, the first error line. Pure text rules
 * over the report bodies; the panel loads the bodies of the runs it lists.
 */

import { blankRunEnd, trimmedTextAfterLeadingBlank } from './textSpans'

const listMarker = /^\s*(?:[-*+]|\d+[.)])/

/**
 * The checkbox and item text of a list line: the groups `/^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.+?)\s*$/`
 * gave, read without retrying the lazy item at every blank. The checkbox counts only when an item follows it.
 */
export function listItemParts(line: string): [string | undefined, string] | null {
  const marker = listMarker.exec(line)
  if (!marker) return null
  const rest = line.slice(marker[0].length)
  const afterBlank = rest.slice(blankRunEnd(rest, 0))
  const box = /^\[([ xX])\]/.exec(afterBlank)
  if (box && afterBlank !== rest) {
    const boxed = trimmedTextAfterLeadingBlank(afterBlank.slice(3))
    if (boxed !== null) return [box[1], boxed]
  }
  const text = trimmedTextAfterLeadingBlank(rest)
  return text === null ? null : [undefined, text]
}

type RunItem = { text: string; done: boolean }

function runItems(body: string): RunItem[] {
  const items: RunItem[] = []
  for (const line of body.split(/\r?\n/)) {
    const match = listItemParts(line)
    if (match?.[1]) items.push({ text: match[1], done: match[0] === 'x' || match[0] === 'X' })
  }
  return items
}

/**
 * "2 new, 1 done": list items the run has that the previous run lacked, and checklist items the
 * previous run had open that this run has checked. "No changes" for the same items, "Changed" when the
 * text differs without list items, '' when there is no previous run to compare with.
 */
export function routineRunDiffLabel(body: string, previousBody: string | undefined): string {
  if (previousBody === undefined) return ''
  const before = new Map(runItems(previousBody).map((item) => [item.text, item.done]))
  const items = runItems(body)
  const added = items.filter((item) => !before.has(item.text)).length
  const done = items.filter((item) => item.done && before.get(item.text) === false).length
  const parts = [...(added ? [`${added} new`] : []), ...(done ? [`${done} done`] : [])]
  if (parts.length) return parts.join(', ')
  return body.trim() === previousBody.trim() ? 'No changes' : 'Changed'
}

/** The first error line of a failed run's body: its `error:` line, else its first line that is not a heading. */
export function routineRunErrorLine(body: string): string {
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const labelled = lines.find((line) => /^[-*]\s*error:/i.test(line))
  if (labelled) return labelled.replace(/^[-*]\s*error:\s*/i, '')
  return lines.find((line) => !line.startsWith('#')) ?? ''
}
