/** The caller's global regex, rewound. Every caller passes a fresh literal, so its state is not shared. */
function globalRegex(pattern: RegExp): RegExp {
  if (!pattern.global) throw new TypeError('textSpans needs a global regex')
  pattern.lastIndex = 0
  return pattern
}

/**
 * Linear span scanners. Each replaces a regex whose unclosed opener makes the engine rescan to
 * the end of the text from every opener (quadratic on `<<<<<…`); these stop at the first miss
 * that no later opener could beat. Each one is the same match as the regex in its comment.
 */

/** `text.replace(/<[^>]+>/gu, with)`, or with `stopAtNewline` `/<[^>\n]+>/gu`. */
export function replaceAngleSpans(text: string, replacement: string, stopAtNewline = false): string {
  let out = ''
  let copied = 0
  let from = 0
  for (;;) {
    const open = text.indexOf('<', from)
    if (open < 0) break
    let scan = open + 1
    while (scan < text.length && text.charAt(scan) !== '>' && !(stopAtNewline && text.charAt(scan) === '\n')) scan += 1
    if (scan >= text.length) break
    if (text.charAt(scan) === '>' && scan > open + 1) {
      out += text.slice(copied, open) + replacement
      copied = scan + 1
      from = scan + 1
    } else {
      // `<>` or a newline inside: every opener before `scan` fails the same way.
      from = scan > open + 1 ? scan : open + 1
    }
  }
  return out + text.slice(copied)
}

/** `text.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/gu, '$1')`: a wiki link keeps its label. */
export function replaceWikiLinks(text: string): string {
  let out = ''
  let copied = 0
  let from = 0
  for (;;) {
    const open = text.indexOf('[[', from)
    if (open < 0) break
    const close = text.indexOf(']', open + 2)
    if (close < 0) break
    if (text.charAt(close + 1) === ']') {
      const inner = text.slice(open + 2, close)
      out += text.slice(copied, open) + inner.slice(inner.indexOf('|') + 1)
      copied = close + 2
      from = close + 2
    } else {
      from = close + 1
    }
  }
  return out + text.slice(copied)
}

/** `text.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')`: a markdown link keeps its label. */
export function replaceMarkdownLinks(text: string): string {
  let out = ''
  let copied = 0
  let from = 0
  for (;;) {
    const open = text.indexOf('[', from)
    if (open < 0) break
    const close = text.indexOf(']', open + 1)
    if (close < 0) break
    if (text.charAt(close + 1) === '(') {
      const end = text.indexOf(')', close + 2)
      if (end < 0) break
      out += text.slice(copied, open) + text.slice(open + 1, close)
      copied = end + 1
      from = end + 1
    } else {
      from = close + 1
    }
  }
  return out + text.slice(copied)
}

/** `text.replace(/open[\s\S]*?close/g, replacement)` where `open` and `close` are global regexes. */
export function replaceBetween(text: string, open: RegExp, close: RegExp, replacement: string): string {
  const openers = globalRegex(open)
  const closers = globalRegex(close)
  let out = ''
  let copied = 0
  for (let start = openers.exec(text); start; start = openers.exec(text)) {
    closers.lastIndex = start.index + start[0].length
    const end = closers.exec(text)
    if (!end) break
    out += text.slice(copied, start.index) + replacement
    copied = end.index + end[0].length
    openers.lastIndex = copied
  }
  return out + text.slice(copied)
}

/**
 * Every `token` match in `text` loses the whitespace run just before it (`text.replace(/\s*token/g, …)`),
 * or with `requireSpace` only when a whitespace run precedes it (`/\s+token/g`). With `keep`, the token
 * stays (`'$&'` as the replacement). `token` is a global regex with no whitespace of its own.
 */
export function dropSpaceBefore(text: string, token: RegExp, options: { requireSpace?: boolean; keep?: boolean } = {}): string {
  const tokens = globalRegex(token)
  let out = ''
  let copied = 0
  for (let hit = tokens.exec(text); hit; hit = tokens.exec(text)) {
    const before = text.slice(copied, hit.index)
    const kept = before.trimEnd()
    if (options.requireSpace && (kept.length === before.length)) continue
    out += kept + (options.keep ? hit[0] : '')
    copied = hit.index + hit[0].length
    if (hit[0].length === 0) tokens.lastIndex += 1
  }
  return out + text.slice(copied)
}

/**
 * The first match of `token` (a regex with no leading whitespace of its own) that starts a line after optional
 * whitespace: `new RegExp('^\\s*' + token.source, 'm')`, or with `terminators` `'\n'` the `(?:^|\n)\s*` form.
 * A match starts a line when the whitespace run before it reaches the text start or holds a terminator.
 * `lineStart` is the index of the first terminator in that run (`-1` when the run reaches the text start),
 * which is where a `(?:^|\n)` match begins.
 */
export function firstAtLineStart(
  text: string,
  token: RegExp,
  terminators = '\n\r\u2028\u2029',
  from = 0,
): (RegExpExecArray & { lineStart: number }) | null {
  const tokens = globalRegex(token)
  tokens.lastIndex = from
  for (let hit = tokens.exec(text); hit; hit = tokens.exec(text)) {
    let start = hit.index
    let firstTerminator = -1
    while (start > from && /\s/u.test(text.charAt(start - 1))) {
      start -= 1
      if (terminators.includes(text.charAt(start))) firstTerminator = start
    }
    if (start === 0 || firstTerminator >= 0) return Object.assign(hit, { lineStart: start === 0 ? 0 : firstTerminator })
    tokens.lastIndex = hit.index + 1
  }
  return null
}

/**
 * Every fenced block's body, as group 1 of a lazy fence-to-fence regex: `opener` is the global regex for the part
 * before the body (the fence, an optional language, then space) with the g and i flags. The body runs to the next closing fence.
 */
export function fencedBodies(text: string, opener: RegExp): string[] {
  const openers = globalRegex(opener)
  const bodies: string[] = []
  for (let open = openers.exec(text); open; open = openers.exec(text)) {
    const bodyStart = open.index + open[0].length
    const close = text.indexOf('```', bodyStart)
    if (close < 0) break
    bodies.push(text.slice(bodyStart, close))
    openers.lastIndex = close + 3
  }
  return bodies
}

/** True for a character an m-flag `^` or `$` stops at, and `.` does not match. */
export const isLineBreak = (char: string | undefined) => char === '\n' || char === '\r' || char === ' ' || char === ' '

/** Where the whitespace run that starts at `from` ends. */
export function blankRunEnd(text: string, from: number): number {
  let end = from
  while (end < text.length && /\s/u.test(text[end] ?? '')) end++
  return end
}

/**
 * The group of `/^\s+(.+)$/.exec(text)`: what follows the leading blank run, or, when nothing does, the
 * blank run's last character; null when there is no leading blank or `.` would have to cross a line break.
 */
export function textAfterLeadingBlank(text: string): string | null {
  const run = blankRunEnd(text, 0)
  if (run === 0) return null
  if (run < text.length) return [...text.slice(run)].some(isLineBreak) ? null : text.slice(run)
  return run >= 2 && !isLineBreak(text[run - 1]) ? text.slice(run - 1) : null
}

/**
 * The group of `/^\s+(.+?)\s*$/.exec(text)`: what follows the leading blank run without its trailing blanks,
 * or, when nothing follows, the last blank after the first that is not a line break; null when there is no
 * leading blank or the text has a line break before its last non-blank.
 */
export function trimmedTextAfterLeadingBlank(text: string): string | null {
  const run = blankRunEnd(text, 0)
  if (run === 0) return null
  if (run < text.length) {
    const item = text.slice(run).trimEnd()
    return [...item].some(isLineBreak) ? null : item
  }
  for (let at = run - 1; at >= 1; at--) if (!isLineBreak(text[at])) return text[at] ?? null
  return null
}
