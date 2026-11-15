import type { QuickAddTrigger } from './quickAddChips'

/**
 * Dictated quick-add text (docs/quick-add-design.md, unit 6): speech has no `@ ^ #`, so phrases
 * stand in for them. "tag seeds" becomes `#seeds` and "due Friday" becomes "Friday" (the parser
 * reads the date). "for Maria Lopez" / "assign to Maria" and "in the Garden project" / "project
 * Garden" are phrases the host resolves once (the dictation choosing moment, KIND-3); a resolved
 * phrase is cut and becomes a chip, an unresolved one stays as words.
 */

export type SpokenPhrase = { trigger: QuickAddTrigger; name: string; start: number; end: number }

const name = String.raw`\p{Lu}[\p{L}'\-]*(?:\s+\p{Lu}[\p{L}'\-]*)?`
const personPhrase = new RegExp(String.raw`(?<![\p{L}])(?:for|assign(?:ed)?\s+to)\s+(${name})`, 'gu')
type PhraseMatch = { index: number; length: number; name: string }

const nameCharacter = /^[\p{L}\p{N}'\- ]$/u
const letterCharacter = /^\p{L}$/u
const blankCharacter = /^\s$/u

/**
 * "in (the) <name> project": the matches of `/(?<![\p{L}])in\s+(?:the\s+)?([\p{L}\p{N}'\- ]+?)\s+project(?![\p{L}])/giu`,
 * in the order and with the groups that regex gives. The lazy name contains a space, which overlaps the blanks
 * before "project", so each name end is looked up in a table built once instead of retried at every character.
 */
export function projectInPhraseMatches(text: string): PhraseMatch[] {
  const points = Array.from(text)
  const count = points.length
  const offsets: number[] = []
  let offset = 0
  for (const point of points) {
    offsets.push(offset)
    offset += point.length
  }
  offsets.push(offset)
  const isLetter = (at: number) => at >= 0 && at < count && letterCharacter.test(points[at] ?? '')
  const isBlank = (at: number) => at < count && blankCharacter.test(points[at] ?? '')
  const wordAt = (word: string, at: number) => at + word.length <= count && points.slice(at, at + word.length).join('').toLowerCase() === word
  const blankEnd = new Array<number>(count + 1).fill(count)
  const nameEnd = new Array<number>(count + 1).fill(count)
  const nextProject = new Array<number>(count + 2).fill(count + 1)
  for (let at = count - 1; at >= 0; at--) {
    blankEnd[at] = isBlank(at) ? (blankEnd[at + 1] ?? count) : at
    nameEnd[at] = nameCharacter.test(points[at] ?? '') ? (nameEnd[at + 1] ?? count) : at
    const word = blankEnd[at] ?? count
    const project = isBlank(at) && wordAt('project', word) && !isLetter(word + 7)
    nextProject[at] = project ? at : (nextProject[at + 1] ?? count + 1)
  }
  // The end of a lazy name that starts at `start`: the first "<blanks>project" inside its name run, or -1.
  const nameStop = (start: number) => {
    if (start >= count || (nameEnd[start] ?? start) === start) return -1
    const stop = nextProject[start + 1] ?? count + 1
    return stop <= (nameEnd[start] ?? start) ? stop : -1
  }
  const matches: PhraseMatch[] = []
  let at = 0
  while (at < count) {
    const found = wordAt('in', at) && !isLetter(at - 1) && isBlank(at + 2) ? matchFrom(at) : null
    if (!found) {
      at++
      continue
    }
    matches.push({ index: offsets[at] ?? 0, length: (offsets[found.end] ?? 0) - (offsets[at] ?? 0), name: text.slice(offsets[found.nameStart], offsets[found.nameStop]) })
    at = found.end
  }
  return matches

  function matchFrom(start: number): { nameStart: number; nameStop: number; end: number } | null {
    const blanks = blankEnd[start + 2] ?? count
    for (let after = blanks; after > start + 2; after--) {
      const tries: number[] = []
      if (wordAt('the', after) && isBlank(after + 3)) for (let name = blankEnd[after + 3] ?? count; name > after + 3; name--) tries.push(name)
      tries.push(after)
      for (const name of tries) {
        const stop = nameStop(name)
        if (stop >= 0) return { nameStart: name, nameStop: stop, end: (blankEnd[stop] ?? count) + 7 }
      }
    }
    return null
  }
}
const projectNamedPhrase = new RegExp(String.raw`(?<![\p{L}])project\s+(${name})`, 'gu')
const tagPhrase = /(?<![\p{L}])tag(?:ged)?\s+(\p{L}[\p{L}\p{N}_-]*)/giu
const duePhrase = /(?<![\p{L}])due\s+(?=\S)/giu

function regexMatches(text: string, pattern: RegExp): PhraseMatch[] {
  pattern.lastIndex = 0
  return [...text.matchAll(pattern)].map((match) => ({ index: match.index, length: match[0].length, name: match[1] ?? '' }))
}

/** The dictated text with tag and due phrases rewritten, and the person and project phrases in it. */
export function spokenQuickAddPhrases(dictated: string): { text: string; phrases: SpokenPhrase[] } {
  const text = dictated.replace(tagPhrase, (_whole, tag: string) => `#${tag}`).replace(duePhrase, '')
  const phrases: SpokenPhrase[] = []
  const add = (trigger: QuickAddTrigger, matches: PhraseMatch[]) => {
    for (const { index: start, length, name } of matches) {
      const end = start + length
      if (!name || phrases.some((phrase) => start < phrase.end && end > phrase.start)) continue
      phrases.push({ trigger, name: name.trim(), start, end })
    }
  }
  add('^', projectInPhraseMatches(text))
  add('^', regexMatches(text, projectNamedPhrase))
  add('@', regexMatches(text, personPhrase))
  return { text, phrases: phrases.sort((left, right) => left.start - right.start) }
}

/** `text` with the resolved phrases cut out and the spaces around them closed up. */
export function withoutSpokenPhrases(text: string, resolved: readonly SpokenPhrase[]): string {
  let out = ''
  let cursor = 0
  for (const phrase of [...resolved].sort((left, right) => left.start - right.start)) {
    out += text.slice(cursor, phrase.start)
    cursor = phrase.end
  }
  return `${out}${text.slice(cursor)}`.replace(/[ \t]{2,}/gu, ' ').trim()
}
