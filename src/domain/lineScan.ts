/**
 * Linear scans for the line patterns `^PREFIX\s+(.+)$` and `^\s*...`. A regex with a
 * whitespace run followed by a group that can also match whitespace retries every split
 * point when a line terminator sits further on; these scans find the same split once.
 */

const SPACE = /\s/u
const LINE_TERMINATORS = '\n\r  '

function lastIndexOfAny(value: string, chars: string): number {
  for (let i = value.length - 1; i >= 0; i -= 1) {
    if (chars.includes(value[i] ?? '')) return i
  }
  return -1
}

/** Index after the whitespace run that starts at `from` (`from` when there is none). */
export function skipSpace(value: string, from: number): number {
  let end = from
  while (end < value.length && SPACE.test(value[end] ?? '')) end += 1
  return end
}

export type RestAfterSpaceOptions = {
  /** The rest may be empty (`(.*)` rather than `(.+)`). */
  allowEmpty?: boolean
  /** The characters the rest must not contain: `.` stops at a line terminator, `[^\n]` at `\n`. */
  terminators?: string
}

/**
 * The text a regex `\s+(.+)$` (or `\s+(.*)$` with `allowEmpty`) captures when it starts at
 * `from`: the greedy whitespace run gives back characters only until the rest holds no
 * terminator. Null when the regex does not match.
 */
export function restAfterSpace(value: string, from: number, options: RestAfterSpaceOptions = {}): string | null {
  const end = skipSpace(value, from)
  if (end === from) return null
  const split = options.allowEmpty ? end : Math.min(end, value.length - 1)
  const lastTerminator = lastIndexOfAny(value, options.terminators ?? LINE_TERMINATORS)
  if (split <= from) return null
  if (split === value.length || split > lastTerminator) return value.slice(split)
  return null
}

/** `^\/name(?:\s+([^\n]*))?$` with the `i` flag: null when the text is not that command. */
export function matchSlashCommand(text: string, name: string): { args: string | undefined } | null {
  const head = `/${name}`
  if (text.length < head.length || text.slice(0, head.length).toLowerCase() !== head.toLowerCase()) return null
  if (text.length === head.length) return { args: undefined }
  const rest = restAfterSpace(text, head.length, { allowEmpty: true, terminators: '\n' })
  return rest === null ? null : { args: rest }
}

function nextTerminatorIndex(value: string, terminators: string): number[] {
  const next = new Array<number>(value.length + 1)
  next[value.length] = value.length
  for (let i = value.length - 1; i >= 0; i -= 1) {
    next[i] = terminators.includes(value[i] ?? '') ? i : (next[i + 1] ?? value.length)
  }
  return next
}

/**
 * The group of `\s+(.+?)TAIL$` starting at `from`, where `tailStart` is where the longest
 * suffix that TAIL accepts begins (TAIL suffixes stay accepted, so the lazy group ends at
 * the first position at or after `tailStart` that leaves it non-empty).
 */
function lazyGroupAfterSpace(value: string, from: number, tailStart: number): string | null {
  const spaceEnd = skipSpace(value, from)
  if (spaceEnd === from) return null
  const nextTerminator = nextTerminatorIndex(value, LINE_TERMINATORS)
  for (let start = spaceEnd; start > from; start -= 1) {
    const end = Math.max(start + 1, tailStart)
    if (end <= value.length && (nextTerminator[start] ?? value.length) >= end) return value.slice(start, end)
  }
  return null
}

/** Index where the longest suffix of the form `\s*` begins. */
function spaceTailStart(value: string): number {
  return value.trimEnd().length
}

/** Index where the longest suffix of the form `\s*#*\s*` begins. */
function closingHashTailStart(value: string): number {
  return spaceTailStart(trimTrailingHashes(value.trimEnd()))
}

function trimTrailingHashes(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '#') end -= 1
  return value.slice(0, end)
}

/** `^PREFIX\s+(.+?)\s*$` for a literal PREFIX: the text after it, trailing whitespace dropped. */
export function lineAfterMarker(line: string, marker: string): string | null {
  if (!line.startsWith(marker)) return null
  return lazyGroupAfterSpace(line, marker.length, spaceTailStart(line))
}

/** `^(#{1,6})\s+(.+?)\s*#*\s*$`: an ATX heading's hashes and text, closing hashes dropped. */
export function atxHeading(line: string): { hashes: string; text: string } | null {
  const hashes = /^#{1,6}/u.exec(line)?.[0]
  if (!hashes) return null
  const text = lazyGroupAfterSpace(line, hashes.length, closingHashTailStart(line))
  return text === null ? null : { hashes, text }
}

/** `/\{[\s\S]*\}/u.exec(text)?.[0]`: from the first `{` to the last `}`. */
export function firstToLastBrace(text: string): string | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start >= 0 && end > start ? text.slice(start, end + 1) : null
}

/** `text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')`: a markdown link becomes its label. */
export function replaceLinkLabels(text: string): string {
  let out = ''
  let copied = 0
  let scan = 0
  for (;;) {
    const open = text.indexOf('[', scan)
    if (open < 0) break
    const close = text.indexOf(']', open + 1)
    if (close < 0) break
    if (close > open + 1 && text[close + 1] === '(') {
      const end = text.indexOf(')', close + 2)
      if (end > close + 2) {
        out += text.slice(copied, open) + text.slice(open + 1, close)
        copied = end + 1
        scan = end + 1
        continue
      }
    }
    scan = close === open + 1 ? open + 1 : close
  }
  return out + text.slice(copied)
}

/**
 * `text.replace(/OPEN[^CLOSE]{min,}CLOSE/g, replacement)` for single-character delimiters:
 * a span runs from an opener to the first closer after it, and an opener with no closer
 * after it ends the scan (no later opener can find one either).
 */
function replaceDelimitedSpans(text: string, open: string, close: string, replacement: string, minInner: 0 | 1): string {
  let out = ''
  let copied = 0
  let scan = 0
  for (;;) {
    const start = text.indexOf(open, scan)
    if (start < 0) break
    const end = text.indexOf(close, start + 1)
    if (end < 0) break
    if (end - start - 1 >= minInner) {
      out += text.slice(copied, start) + replacement
      copied = end + 1
      scan = end + 1
    } else {
      scan = start + 1
    }
  }
  return out + text.slice(copied)
}

/** `text.replace(/<[^>]+>/g, '')`: drop `<...>` spans. */
export function removeAngleSpans(text: string): string {
  return replaceDelimitedSpans(text, '<', '>', '', 1)
}

/** `text.replace(/\([^)]*\)/gu, ' ')`: each parenthesised span becomes a space. */
export function blankParenSpans(text: string): string {
  return replaceDelimitedSpans(text, '(', ')', ' ', 0)
}

/** `text.replace(/(?<=[A-Za-z_]\w*)OPEN/gu, replacement)`: an opener right after a word that has a letter or underscore. */
export function replaceAfterIdentifier(text: string, open: string, replacement: string): string {
  let out = ''
  let wordHasLetter = false
  for (const ch of text) {
    if (/\w/u.test(ch)) {
      if (/[A-Za-z_]/u.test(ch)) wordHasLetter = true
      out += ch
      continue
    }
    out += ch === open && wordHasLetter ? replacement : ch
    wordHasLetter = false
  }
  return out
}

/** `/^\s*#{1,6}\s+(.*)$/u.exec(line)?.[1]`: the text of a `#` heading line. */
export function hashHeadingText(line: string): string | null {
  const start = skipSpace(line, 0)
  let end = start
  while (line[end] === '#') end += 1
  if (end === start || end - start > 6) return null
  return restAfterSpace(line, end, { allowEmpty: true })
}

/** `/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/u`: a list item's number (when ordered) and text. */
export function listItem(line: string): { ordinal: string | undefined; text: string } | null {
  const start = skipSpace(line, 0)
  const first = line[start]
  let end = start
  let ordinal: string | undefined
  if (first === '-' || first === '*' || first === '+') {
    end = start + 1
  } else {
    while (end < line.length && /[0-9]/u.test(line[end] ?? '')) end += 1
    if (end === start || (line[end] !== '.' && line[end] !== ')')) return null
    ordinal = line.slice(start, end)
    end += 1
  }
  const text = restAfterSpace(line, end, { allowEmpty: true })
  return text === null ? null : { ordinal, text }
}

/** `/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(line)`: a markdown table's rule row. */
export function isTableRule(line: string): boolean {
  let body = line.trim()
  if (body.startsWith('|')) body = body.slice(1)
  if (body.endsWith('|')) body = body.slice(0, -1)
  return body.split('|').every((cell) => /^:?-{2,}:?$/u.test(cell.trim()))
}

/** `/^```[^\n]*\n?([\s\S]*?)\n```$/u.exec(text)?.[1]`: the body of a text that is one fenced block. */
export function fencedBlockBody(text: string): string | null {
  if (text.length < 7 || !text.startsWith('```') || !text.endsWith('\n```')) return null
  const firstNewline = text.indexOf('\n', 3)
  const bodyEnd = text.length - 4
  const bodyStart = firstNewline + 1 <= bodyEnd ? firstNewline + 1 : firstNewline
  return text.slice(bodyStart, bodyEnd)
}

/** The ranges `/```[^\n]*\n?[\s\S]*?\n```/gu` matches: a fence opens at a triple backtick and closes at the next `\n```. */
export function fencedBlockRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  let from = 0
  for (;;) {
    const start = text.indexOf('```', from)
    if (start < 0) break
    const newline = text.indexOf('\n', start + 3)
    if (newline < 0) break
    // The opening line's newline is taken first; the closing fence may only reuse it when nothing later closes.
    let close = text.indexOf('\n```', newline + 1)
    if (close < 0) {
      if (!text.startsWith('\n```', newline)) break
      close = newline
    }
    ranges.push({ start, end: close + 4 })
    from = close + 4
  }
  return ranges
}

/** `/^(\s*)([\s\S]*?)(\s*)$/u`: the whitespace around a text and what sits between. */
export function splitOuterSpace(text: string): { lead: string; body: string; trail: string } {
  const body = text.trim()
  const lead = body ? text.slice(0, text.length - text.trimStart().length) : text
  return { lead, body, trail: body ? text.slice(lead.length + body.length) : '' }
}

/** The trimmed text between each match of the global regex `open` and the next match of the global regex `close`, as `/<tag>\s*([\s\S]*?)\s*<\/tag>/gi` finds them. */
export function taggedBlocks(text: string, open: RegExp, close: RegExp): string[] {
  const blocks: string[] = []
  let from = 0
  for (;;) {
    open.lastIndex = from
    const opening = open.exec(text)
    if (!opening) break
    const start = opening.index + opening[0].length
    close.lastIndex = start
    const closing = close.exec(text)
    if (!closing) break
    blocks.push(text.slice(start, closing.index).trim())
    from = closing.index + closing[0].length
  }
  return blocks
}
