/**
 * The assignee phrase of a natural task search: `for X`, `assigned to X` or `assignee X`,
 * where X runs up to a `due`, `overdue` or `with` word or the end of the text. A single
 * forward pass finds what the regex
 * `/\b(?:for|assigned\s+to|assignee)\s+(.+?)(?=\s+\bdue\b|\s+\boverdue\b|\s+\bwith\b|$)/i`
 * finds, without retrying every split of a long whitespace run.
 */
import { skipSpace } from '../domain/lineScan'

export type AssigneePhrase = { text: string; person: string }

const KEYWORD = /\b(?:for|assigned\s+to|assignee)(?=\s)/giu
const STOP_WORD = /(?:due|overdue|with)\b/iy
const SPACE = /\s/u
const TERMINATORS = '\n\r  '

export function matchAssigneePhrase(input: string): AssigneePhrase | null {
  const length = input.length
  // nextTerminator[i]: first line terminator at or after i; nextStop[i]: first lookahead hit at or after i.
  const nextTerminator = new Array<number>(length + 1)
  const nextStop = new Array<number>(length + 1)
  nextTerminator[length] = length
  nextStop[length] = length
  const wordAfterRun = new Map<number, boolean>()
  const runEnd = new Array<number>(length + 1)
  runEnd[length] = length
  for (let i = length - 1; i >= 0; i -= 1) {
    const ch = input[i] ?? ''
    nextTerminator[i] = TERMINATORS.includes(ch) ? i : nextTerminator[i + 1] ?? length
    runEnd[i] = SPACE.test(ch) ? runEnd[i + 1] ?? length : i
  }
  const isStop = (j: number): boolean => {
    if (j === length) return true
    if (!SPACE.test(input[j] ?? '')) return false
    const word = runEnd[j] ?? length
    if (word >= length) return false
    let hit = wordAfterRun.get(word)
    if (hit === undefined) {
      STOP_WORD.lastIndex = word
      hit = STOP_WORD.test(input)
      wordAfterRun.set(word, hit)
    }
    return hit
  }
  for (let i = length; i >= 0; i -= 1) nextStop[i] = isStop(i) ? i : nextStop[i + 1] ?? length

  KEYWORD.lastIndex = 0
  for (let match = KEYWORD.exec(input); match; match = KEYWORD.exec(input)) {
    const keywordEnd = match.index + match[0].length
    const spaceEnd = skipSpace(input, keywordEnd)
    for (let start = spaceEnd; start > keywordEnd; start -= 1) {
      const stop = nextStop[Math.min(start + 1, length)] ?? length
      if (start + 1 <= length && stop >= start + 1 && stop <= (nextTerminator[start] ?? length)) {
        return { text: input.slice(match.index, stop), person: input.slice(start, stop) }
      }
    }
    KEYWORD.lastIndex = match.index + 1
  }
  return null
}
