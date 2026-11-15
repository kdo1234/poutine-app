/**
 * Heredoc bodies of a shell command, found by a scan instead of one backtracking regex.
 * Same matches as `/<<-?\s*(['"]?)(\w+)\1[^\n]*\n.*?\n\s*\2\s*(\n|$)/gs`.
 * The permission hooks (deny-guard, wait-loop-guard) share it.
 */

const isWord = (c) => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_')
const isWs = (c) => c !== undefined && /\s/.test(c)

/** End index of a heredoc that starts at `start`, or -1. Same matches as a heredoc scan, without a backtracking regex. */
function matchHeredoc(text, start) {
  if (text[start] !== '<' || text[start + 1] !== '<') return -1
  const tries = text[start + 2] === '-' ? [start + 3, start + 2] : [start + 2]
  for (const after of tries) {
    const end = matchHeredocAfterDash(text, after)
    if (end > start) return end
  }
  return -1
}

function matchHeredocAfterDash(text, pos) {
  let wsEnd = pos
  while (wsEnd < text.length && isWs(text[wsEnd])) wsEnd++
  for (let ws = wsEnd; ws >= pos; ws--) {
    const end = matchHeredocDelim(text, ws)
    if (end >= 0) return end
  }
  return -1
}

function matchHeredocDelim(text, pos) {
  const quotes = []
  if (text[pos] === "'" || text[pos] === '"') quotes.push(text[pos])
  quotes.push('')
  for (const quote of quotes) {
    const wordAt = pos + (quote ? 1 : 0)
    let wordEnd = wordAt
    while (wordEnd < text.length && isWord(text[wordEnd])) wordEnd++
    for (let w = wordEnd; w > wordAt; w--) {
      const delim = text.slice(wordAt, w)
      let cursor = w
      if (quote) {
        if (text[cursor] !== quote) continue
        cursor++
      }
      while (cursor < text.length && text[cursor] !== '\n') cursor++
      if (text[cursor] !== '\n') continue
      const end = matchHeredocBody(text, cursor + 1, delim)
      if (end >= 0) return end
    }
  }
  return -1
}

function heredocCloserEnd(text, from, delim) {
  let wsEnd = from
  while (wsEnd < text.length && isWs(text[wsEnd])) wsEnd++
  for (let w = wsEnd; w >= from; w--) {
    if (!text.startsWith(delim, w)) continue
    const after = w + delim.length
    let trailEnd = after
    while (trailEnd < text.length && isWs(text[trailEnd])) trailEnd++
    for (let t = trailEnd; t >= after; t--) {
      if (t === text.length || text[t] === '\n') return text[t] === '\n' ? t + 1 : t
    }
  }
  return -1
}

function matchHeredocBody(text, pos, delim) {
  for (let i = pos; i < text.length; i++) {
    if (text[i] !== '\n') continue
    const end = heredocCloserEnd(text, i + 1, delim)
    if (end >= 0) return end
  }
  return -1
}

/** Heredoc bodies replaced by a newline. They are text written to a file, not commands. */
export function stripHeredocs(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '<' && text[i + 1] === '<') {
      const end = matchHeredoc(text, i)
      if (end > i) {
        out += '\n'
        i = end
        continue
      }
    }
    out += text[i]
    i++
  }
  return out
}
