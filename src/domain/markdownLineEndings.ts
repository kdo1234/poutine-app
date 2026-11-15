// Line-ending helpers with no markdown-parser dependency: the vault save
// boundary uses them on every note write, so they must not pull mdast into
// the startup chunk (tests/perf/bundleBudget.perf.test.ts). This is also the
// one owner of decoding vault text (WN2).

/**
 * Vault text as the app reads it (WN2): without one leading UTF-8 byte order mark (U+FEFF),
 * which Windows editors and some sync tools write. Left in place it hides the `+++` fence and
 * the first key, and the object is unreadable. The file is not rewritten on read; the next app
 * save writes canonical bytes, without the mark. Swift: `VaultText` (PoutineSyncCore).
 * A NUL byte means a binary file, which is refused, never read as text.
 */
export function decodeVaultText(text: string): string {
  if (text.includes('\u0000')) throw new Error("This isn't a text file.")
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** The line ending a document predominantly uses (CRLF only when it outnumbers bare LF). */
export function markdownLineEnding(text: string): '\r\n' | '\n' {
  const crlf = text.match(/\r\n/gu)?.length ?? 0
  const lf = (text.match(/\n/gu)?.length ?? 0) - crlf
  return crlf > lf ? '\r\n' : '\n'
}

/** The lines of `text`: LF, CRLF and a lone CR each end a line, and no line keeps a CR. The
 *  Swift twin VaultText.lines reads shared/contracts/vault-text/line-cases.json the same way. */
export function markdownTextLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/u)
}

/** Where each line starts in `text`. The ending between two lines is two characters only for
 *  CRLF, so an index into `text` still names the same line. */
export function markdownTextLineStarts(text: string): Array<{ line: string; start: number }> {
  const lines = markdownTextLines(text)
  const spans: Array<{ line: string; start: number }> = []
  let offset = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    spans.push({ line, start: offset })
    if (index === lines.length - 1) break
    const at = offset + line.length
    offset = at + (text.startsWith('\r\n', at) ? 2 : 1)
  }
  return spans
}

/** Converts `text` to the given line ending. */
export function withLineEnding(text: string, ending: '\r\n' | '\n'): string {
  const normalized = text.replace(/\r\n/gu, '\n')
  return ending === '\n' ? normalized : normalized.replace(/\n/gu, '\r\n')
}
