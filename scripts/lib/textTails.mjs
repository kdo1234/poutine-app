// Linear replacements for the regexes `X.*$`, `X+$`, `//.*$` and `/* ... */`, whose backtracking is
// super-linear on a long run of the marker (Sonar S8786). Each keeps the matches of the regex it replaces.

const LINE_BREAKS = ['\n', '\r', '\u2028', '\u2029']

/** Index just after the last line terminator of `text` (what `.` cannot cross), or 0. */
function lastLineStart(text) {
  let at = -1
  for (const breaker of LINE_BREAKS) at = Math.max(at, text.lastIndexOf(breaker))
  return at + 1
}

/** Where `/<marker>.*$/u` (no `m` flag) starts in `text`: the first `marker` after the last line break, or -1. `marker` is a RegExp without flags that g or y change. */
export function tailStart(text, marker) {
  const from = lastLineStart(text)
  const found = text.slice(from).search(marker)
  return found < 0 ? -1 : from + found
}

/** `text.replace(/<marker>.*$/u, replacement)`. */
export function replaceTail(text, marker, replacement = '') {
  const at = tailStart(text, marker)
  return at < 0 ? text : text.slice(0, at) + replacement
}

/** `text.replace(/<char>+$/u, '')`. */
export function stripTrailing(text, char) {
  let end = text.length
  while (end > 0 && text[end - 1] === char) end--
  return text.slice(0, end)
}

/** `text.replace(/\/\*[\s\S]*?\*\//g, '')`. An unclosed `/*` stays. */
export function stripBlockComments(text) {
  let out = ''
  let from = 0
  for (;;) {
    const open = text.indexOf('/*', from)
    if (open < 0) break
    const close = text.indexOf('*/', open + 2)
    if (close < 0) break
    out += text.slice(from, open)
    from = close + 2
  }
  return out + text.slice(from)
}

/**
 * `text.replace(/\/\/.*$/gm, '')`, or with `keepAfterColon` `text.replace(/(^|[^:])\/\/.*$/gm, '$1')`:
 * every line loses its first `//` and the rest of the line (a `//` right after `:` stays when asked).
 */
export function stripLineComments(text, { keepAfterColon = false } = {}) {
  const parts = text.split(/([\n\r\u2028\u2029])/u)
  for (let i = 0; i < parts.length; i += 2) {
    let at = parts[i].indexOf('//')
    if (keepAfterColon) {
      while (at > 0 && parts[i][at - 1] === ':') at = parts[i].indexOf('//', at + 1)
    }
    if (at >= 0) parts[i] = parts[i].slice(0, at)
  }
  return parts.join('')
}

/** `text.replace(/\n\s*$/u, '')`: the first newline of the trailing whitespace goes, with everything after it. */
export function stripFinalLineBreak(text) {
  const at = text.indexOf('\n', text.trimEnd().length)
  return at < 0 ? text : text.slice(0, at)
}

/**
 * Where the doc comment that ends `text` starts, or -1: the index `/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n$/u.exec(text)`
 * gives. `text` ends with the comment's closing `*` `/` and a newline; the opener is the first `/**` that
 * has no earlier closer between it and that one.
 */
export function trailingDocCommentStart(text) {
  if (!text.endsWith('*/\n')) return -1
  const close = text.length - 3
  const previousClose = text.lastIndexOf('*/', close - 1)
  const open = text.indexOf('/**', Math.max(0, previousClose - 2))
  return open >= 0 && open + 3 <= close ? open : -1
}

/** The end of the comment that starts at `at` (a whole block comment, or a line comment to its line break), or -1. */
function commentEnd(text, at) {
  if (text.startsWith('//', at)) {
    const lineBreak = text.indexOf('\n', at + 2)
    return lineBreak < 0 ? text.length : lineBreak
  }
  if (!text.startsWith('/*', at)) return -1
  const close = text.indexOf('*/', at + 2)
  return close < 0 ? -1 : close + 2
}

/**
 * Where `keyword` (a sticky regex) first matches at a line start, or after a line start's run of whole
 * comments and blanks: the index the keyword group of
 * `/(^|\n)((?:\s*(?:<block comment>|\/\/[^\n]*)(?:\s|<block comment>|\/\/[^\n]*)*)?)(<keyword>)/` starts at, read
 * as a scan. A keyword inside a comment does not count (the regex could stop a line comment early). -1 when none.
 */
export function keywordAfterLeadingComments(text, keyword) {
  for (let lineStart = 0; lineStart >= 0 && lineStart <= text.length; ) {
    let at = lineStart
    let blankEnd = at
    while (blankEnd < text.length && /\s/u.test(text[blankEnd])) blankEnd++
    if (commentEnd(text, blankEnd) >= 0) {
      at = blankEnd
      for (;;) {
        const end = commentEnd(text, at)
        if (end >= 0) at = end
        else if (at < text.length && /\s/u.test(text[at])) at++
        else break
      }
    }
    keyword.lastIndex = at
    if (keyword.test(text)) return at
    const lineBreak = text.indexOf('\n', lineStart)
    lineStart = lineBreak < 0 ? -1 : lineBreak + 1
  }
  return -1
}
