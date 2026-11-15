import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { trimTrailingWhitespace } from '../../domain/trailingTrim.ts'
/**
 * "This confused me" (PLAN.md §17 item 2): passages the learner flags on a page's Read tab, kept as
 * lines in one vault note, "Learn: confusing passages". A note (not per-device storage) so the flags
 * sync, the learner can write comments under any line, and whoever rewrites the pages can read them.
 * Pure: the caller loads and saves the note.
 *
 * A flag line is `- <slug> · <section>: "<passage>"`. Lines that don't match (the learner's own
 * comments, the heading) are kept as they are and ignored here.
 */

export const CONFUSION_NOTE_ID = 'note_learnconfusing'

export const CONFUSION_NOTE_HEADER = [
  '# Learn: confusing passages',
  '',
  'Passages you marked "This confused me" in Learn. Write your own comments under any line.',
  '',
].join('\n')

/** Longest passage kept on a line; longer ones are cut with "…". */
export const CONFUSION_PASSAGE_CHARS = 240

export interface ConfusionFlag {
  slug: string
  /** The Read tab section, e.g. "How it works". */
  section: string
  /** The passage, on one line. */
  text: string
}

/** The passage as stored: one line, whitespace collapsed, cut to `CONFUSION_PASSAGE_CHARS`. */
export function confusionPassage(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > CONFUSION_PASSAGE_CHARS ? `${line.slice(0, CONFUSION_PASSAGE_CHARS - 1).trimEnd()}…` : line
}

function flagLine(flag: ConfusionFlag): string {
  return `- ${flag.slug} · ${flag.section}: "${confusionPassage(flag.text)}"`
}

const FLAG_LINE = /^- ([a-z0-9-]+) · ([^:]+): "(.*)"$/u

export function parseConfusionFlags(body: string): ConfusionFlag[] {
  const flags: ConfusionFlag[] = []
  for (const line of markdownTextLines(body)) {
    const match = FLAG_LINE.exec(line.trimEnd())
    if (match) flags.push({ slug: match[1] ?? '', section: match[2] ?? '', text: match[3] ?? '' })
  }
  return flags
}

function sameConfusion(a: ConfusionFlag, b: ConfusionFlag): boolean {
  return a.slug === b.slug && a.section === b.section && confusionPassage(a.text) === confusionPassage(b.text)
}

export function isConfusionFlagged(flags: readonly ConfusionFlag[], flag: ConfusionFlag): boolean {
  return flags.some((item) => sameConfusion(item, flag))
}

/** Adds the flag's line (creating the note's heading if the body is empty), or removes it if present. */
export function toggleConfusionFlag(body: string, flag: ConfusionFlag): string {
  const target = flagLine(flag)
  const lines = markdownTextLines(body)
  const index = lines.findIndex((line) => line.trimEnd() === target)
  if (index >= 0) {
    lines.splice(index, 1)
    return lines.join('\n')
  }
  const base = body.trim() ? trimTrailingWhitespace(body) : CONFUSION_NOTE_HEADER.trimEnd()
  return `${base}\n${target}\n`
}
