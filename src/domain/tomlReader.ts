import { parse as parseSpecTomlDocument, stringify as stringifySpecTomlDocument, TomlError } from 'smol-toml'
import { formatBytes } from './appLocale.ts'
import { decodeVaultText, markdownTextLines } from './markdownLineEndings.ts'
import { decodeJsonOrThrow, isString } from './jsonDecode.ts'
import { maxVaultObjectBytes } from './limits.ts'
import { utf8ByteLength } from './utf8ByteLength.ts'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

/**
 * The one TOML reader and string writer for vault files: `smol-toml` (a full TOML 1.0 parser).
 * Used by the app (objectYaml.ts), by Learn files and by the merge engine that Swift runs
 * through JavaScriptCore (vaultFileMerge.ts), so every platform reads a file the same way
 * (SYNC-2). Vault files are spec TOML and nothing else (D6, VF6/VF7): a multi-line string reads
 * as the spec says, and a bare date or time is a TOML date (a `Date`), never text. Files in the
 * old `"""` dialect are not read as they were written (a clean break, no conversion).
 */

/** A root statement's span and comments. `comment`: its inline comment (on its last line, after
 *  the value or header); `innerComments`: comment lines inside a multi-line value (an array). A
 *  key's span runs to its line end, so it holds both; a header's ends before its comment. */
type TomlStatement = {
  kind: 'key' | 'header'
  head: string
  start: number
  end: number
  comment: string | null
  innerComments: string[]
}

export type TomlScan = {
  /** Root key/value statements and table headers, as spans of the LF-normalized source. */
  statements: TomlStatement[]
  /** The LF-normalized source the spans index. */
  source: string
}

const delimiter = /[\s,[\]{}=#"']/u

/** The largest vault object file Poutine reads (D10, VF12): a bigger one is refused whole, never
 *  cut short. A text value over the merge engine's 1 MiB (`maxMergeTextBytes`) still opens; when two
 *  devices both change it, sync keeps both versions as a conflict instead of merging its lines.
 *  The number is `maxVaultObjectBytes` in shared/contracts/limits.json. */
export { maxVaultObjectBytes }

/** How deep arrays and inline tables may nest in a vault file (D10): deeper is refused. */
export const maxTomlDepth = 32

/** The start of the refusal of a Markdown file with a YAML `---` header (D11, VF13): the read-error
 *  notice tells it apart by this text, which is all of the error that crosses the index boundary. */
export const yamlNoteRefusal = 'It has a YAML (---) header, as an Obsidian note does'

/** A vault file Poutine refuses to read (D10/D11), with why: `too-large` (over
 *  `maxVaultObjectBytes`) or `yaml-header` (an Obsidian-style `---` note, D11). */
export type VaultFileRefusalCode = 'too-large' | 'yaml-header'

export class VaultFileRefusedError extends Error {
  readonly code: VaultFileRefusalCode

  constructor(code: VaultFileRefusalCode, message: string) {
    super(message)
    this.name = 'VaultFileRefusedError'
    this.code = code
  }
}

/** Refuses a note with a closed YAML `---` header (D11, VF13): Poutine has no YAML reader, so it
 *  never touches the file. */
export function assertNoYamlHeader(text: string) {
  if (!splitYamlFrontmatter(text)) return
  throw new VaultFileRefusedError('yaml-header', `${yamlNoteRefusal}; Poutine notes have a TOML (+++) header. The file is left as it is.`)
}

/** Refuses a vault file over `maxVaultObjectBytes`; every vault object read passes here first. */
function assertVaultObjectSize(text: string) {
  const bytes = utf8ByteLength(text, maxVaultObjectBytes)
  if (bytes <= maxVaultObjectBytes) return
  throw new VaultFileRefusedError('too-large', `It is over ${formatBytes(maxVaultObjectBytes, 1)}, the most Poutine reads in one vault object, so it was not read (nothing of it is cut off). Split it, or keep the large part as an attachment.`)
}

/** A TOML basic string for `value` (JSON escapes, which TOML shares, plus DEL, which TOML forbids raw). */
export function tomlBasicString(value: string) {
  return JSON.stringify(value).replace(/\u007f/gu, '\\u007f')
}

/** The escaped body of `tomlBasicString` (no surrounding quotes). Capture writes this inside quotes. */
export function tomlEscapedBasicString(value: string) {
  const quoted = tomlBasicString(value)
  return quoted.slice(1, -1)
}

/** The canonical form of a text value: a multi-line value ends without whitespace (VF17). The
 *  writer canonicalizes before it chooses a form, so a re-save writes the same bytes (VF6). */
/** `text.replace(/\]+\s*$/u, '')`: the final run of `]` and the space after it go; text with no final `]` stays. */
function withoutClosingBrackets(text: string): string {
  const trimmed = text.trimEnd()
  return trimmed.endsWith(']') ? trimTrailingAny(trimmed, ']') : text
}

export function canonicalTomlText(value: string) {
  return value.includes('\n') ? value.trimEnd() : value
}

/** What a multi-line literal can't hold: `'''`, a control character other than tab and newline,
 *  and a line that is exactly `+++` (it would close a Markdown object's frontmatter early, VF1). */
// eslint-disable-next-line no-control-regex -- the control characters a TOML literal string can't hold.
const literalUnsafe = /'''|[\u0000-\u0008\u000b-\u001f\u007f]|(?:^|\n)\+\+\+(?:\n|$)/u

/**
 * A text value as spec TOML (D6): canonicalized first, then a single-line value is a basic
 * string, and a multi-line one is a literal string `'''\n…'''` closing on its last line (backslashes
 * and quotes stay as written). A multi-line value a literal can't hold is one escaped basic string.
 */
export function tomlStringValue(value: string) {
  const text = canonicalTomlText(value)
  if (!text.includes('\n') || literalUnsafe.test(text)) return tomlBasicString(text)
  return `'''\n${text}'''`
}

/** The end of a multi-line string opened by `quote` (three of it) at `open`: after the closing
 *  run, which may hold one or two more quotes as content. Basic strings skip their escapes. */
function multilineStringEnd(source: string, open: number, quote: string) {
  let index = open + 3
  while (index < source.length) {
    if (quote === '"' && source[index] === '\\') {
      index += 2
      continue
    }
    if (source.startsWith(quote.repeat(3), index)) {
      let end = index + 3
      while (end < index + 5 && source[end] === quote) end += 1
      return end
    }
    index += 1
  }
  throw new Error('Invalid TOML: a multi-line string was not closed.')
}

function keyHead(raw: string) {
  const text = raw.trim()
  if (text.startsWith('"')) {
    const end = text.indexOf('"', 1)
    try {
      return decodeJsonOrThrow(text.slice(0, end + 1), isString)
    } catch {
      // best-effort: a value that does not decode is kept as text
      return text
    }
  }
  if (text.startsWith("'")) return text.slice(1, Math.max(1, text.indexOf("'", 1)))
  return (text.split('.')[0] ?? '').trim()
}

/** Scan a TOML text once and record its root statements (the spans that keep unknown keys verbatim). */
export function scanToml(text: string): TomlScan {
  const source = decodeVaultText(text).replace(/\r\n?/gu, '\n')
  const statements: TomlStatement[] = []
  const stack: string[] = []
  const length = source.length
  let index = 0
  let expectValue = false
  let lineStart = true
  type OpenStatement = { head: string; start: number; comment: string | null; innerComments: string[] }
  let open: OpenStatement | null = null
  const openStatement = (head: string, start: number) => {
    open = { head, start, comment: null, innerComments: [] }
  }
  const closeStatement = (end: number) => {
    if (open) statements.push({ kind: 'key', ...open, end })
    open = null
  }
  const afterValue = () => {
    expectValue = stack[stack.length - 1] === '['
  }
  while (index < length) {
    const char = source[index]
    if (char === '\n') {
      index += 1
      if (stack.length === 0) {
        closeStatement(index - 1)
        expectValue = false
        lineStart = true
      }
      continue
    }
    if (char === ' ' || char === '\t') {
      index += 1
      continue
    }
    if (char === '#') {
      const end = source.indexOf('\n', index)
      const stop = end < 0 ? length : end
      const comment = source.slice(index, stop).trimEnd()
      // `open` is set through openStatement, which control-flow narrowing doesn't follow.
      const statement = open as OpenStatement | null
      if (statement && stack.length === 0) statement.comment = comment
      else if (statement) statement.innerComments.push(comment)
      index = stop
      continue
    }
    const startsStatement = lineStart && stack.length === 0 && !expectValue
    lineStart = false
    if (char === '"' || char === "'") {
      if (source.startsWith(char.repeat(3), index)) {
        if (!expectValue) throw new Error('Invalid TOML: a multi-line string cannot be a key.')
        index = multilineStringEnd(source, index, char)
        afterValue()
        continue
      }
      let end = index + 1
      while (end < length && source[end] !== char && source[end] !== '\n') end += char === '"' && source[end] === '\\' ? 2 : 1
      const stop = Math.min(end + 1, length)
      if (startsStatement) openStatement(keyHead(source.slice(index, stop)), index)
      index = stop
      if (expectValue) afterValue()
      continue
    }
    if (char === '[' && startsStatement) {
      let end = index
      let quote = ''
      while (end < length && source[end] !== '\n' && (quote || source[end] !== '#')) {
        if (quote) {
          if (source[end] === quote) quote = ''
        } else if (source[end] === '"' || source[end] === "'") {
          quote = source[end] ?? ''
        }
        end += 1
      }
      const header = source.slice(index, end)
      const lineEnd = source.indexOf('\n', end)
      const comment = source[end] === '#' ? source.slice(end, lineEnd < 0 ? length : lineEnd).trimEnd() : null
      statements.push({ kind: 'header', head: keyHead(withoutClosingBrackets(trimLeadingAny(header, '['))), start: index, end, comment, innerComments: [] })
      index = end
      continue
    }
    if (char === '[' || char === '{') {
      stack.push(char)
      expectValue = char === '['
      index += 1
      continue
    }
    if (char === ']' || char === '}') {
      stack.pop()
      afterValue()
      index += 1
      continue
    }
    if (char === ',') {
      expectValue = stack[stack.length - 1] === '['
      index += 1
      continue
    }
    if (char === '=') {
      expectValue = true
      index += 1
      continue
    }
    let end = index
    while (end < length && !delimiter.test(source[end] ?? '')) end += 1
    if (end === index) end += 1
    if (expectValue) afterValue()
    else if (startsStatement) openStatement(keyHead(source.slice(index, end)), index)
    index = end
  }
  closeStatement(length)
  return { statements, source }
}

/** Read a spec TOML document (vault objects, Learn files, merges): smol-toml as is, so a bare date
 *  or time is a TOML date (`Date`) and a multi-line string reads as TOML 1.0 says. A leading BOM is
 *  dropped and CR LF read as LF (VF17). Throws on invalid TOML. */
export function parseSpecToml(text: string): Record<string, unknown> {
  assertVaultObjectSize(text)
  return parseSpecTomlDocument(decodeVaultText(text).replace(/\r\n?/gu, '\n'), { maxDepth: maxTomlDepth })
}

/** A `parseSpecToml` syntax error in words for a config field: its 1-based line (null when the
 *  error is no TOML syntax error) and its cause, without the parser's code excerpt. */
export function tomlSyntaxProblem(error: unknown): { line: number | null; cause: string } {
  const message = error instanceof Error ? error.message : String(error)
  const cause = (markdownTextLines(message)[0] ?? '').replace(/^Invalid TOML document: /u, '')
  return { line: error instanceof TomlError ? error.line : null, cause }
}

/** Write a table as spec TOML (smol-toml's writer): unknown keys and unknown kinds. */
export function stringifySpecToml(value: Record<string, unknown>): string {
  return stringifySpecTomlDocument(value)
}

/** Read one TOML value written as text (`"a"`, `5`, `["x"]`, `2026-10-04`); undefined when it isn't one. */
export function parseTomlValueText(text: string): unknown {
  try {
    const parsed = parseSpecToml(`value = ${text.trim()}\n`)
    return Object.hasOwn(parsed, 'value') && Object.keys(parsed).length === 1 ? parsed.value : undefined
  } catch {
    // best-effort: text that is not a TOML value stays unread
    return undefined
  }
}

/** A top-level scalar or string list, the shape native capture reads (`TomlFields.Value`).
 *  A string is decoded. A bare scalar's text is its spelling in the file, comment removed
 *  (a local date stays `2026-03-04`). A list keeps only strings. */
export type TomlTopField =
  | { kind: 'string'; text: string }
  | { kind: 'bare'; text: string }
  | { kind: 'strings'; list: string[] }

const tomlInstantText = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})$/

/** Top-level keys before the first table header. A key written twice keeps its first value.
 *  A bare dotted key is not a field (it is a table path). Invalid text throws the scanner's error. */
export function readTomlTopFields(text: string): Record<string, TomlTopField> {
  const scan = scanToml(text)
  const result: Record<string, TomlTopField> = {}
  for (const statement of scan.statements) {
    if (statement.kind === 'header') break
    if (Object.hasOwn(result, statement.head) || bareDottedKey(scan.source, statement.start, statement.end)) continue
    const raw = valueSource(scan.source, statement.start, statement.end)
    if (!raw) continue
    const field = tomlTopField(parseTomlValueText(raw), raw)
    if (field) result[statement.head] = field
  }
  return result
}

/** A string value, or a bare scalar's text, for `key`; null when absent or a list. */
export function tomlFieldString(key: string, text: string): string | null {
  const field = readTomlTopFields(text)[key]
  if (!field || field.kind === 'strings') return null
  return field.text
}

/** A list of strings for `key`; null when absent or not a list. */
export function tomlFieldStrings(key: string, text: string): string[] | null {
  const field = readTomlTopFields(text)[key]
  return field?.kind === 'strings' ? field.list : null
}

/** The instant a date-time value names, in epoch milliseconds; null for a date, a local
 *  date-time with no offset, or anything else. Whole seconds and milliseconds are one instant. */
export function tomlFieldInstant(text: string): number | null {
  const trimmed = text.trim()
  if (!tomlInstantText.test(trimmed)) return null
  const ms = Date.parse(trimmed)
  return Number.isNaN(ms) ? null : ms
}

/** A bare `a.b` key (a table path). A quoted key may contain a dot and is still one field. */
function bareDottedKey(source: string, start: number, end: number): boolean {
  const slice = source.slice(start, end)
  const eq = slice.indexOf('=')
  const key = (eq < 0 ? slice : slice.slice(0, eq)).trim()
  if (key.startsWith('"') || key.startsWith("'")) return false
  return key.includes('.')
}

/** The value text of one key statement (the span is the line, comment included). */
function valueSource(source: string, start: number, end: number): string | null {
  const slice = source.slice(start, end)
  let quote = ''
  for (let index = 0; index < slice.length; index += 1) {
    const char = slice[index]
    if (quote) {
      if (char === '\\' && quote === '"') { index += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '=') return slice.slice(index + 1).trim()
  }
  return null
}

function tomlTopField(value: unknown, raw: string): TomlTopField | null {
  if (typeof value === 'string') return { kind: 'string', text: value }
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (value instanceof Date && !Number.isNaN(value.getTime()))) {
    const text = bareSpelling(raw)
    return text ? { kind: 'bare', text } : null
  }
  if (Array.isArray(value)) return { kind: 'strings', list: value.filter((item): item is string => typeof item === 'string') }
  return null
}

/** A bare scalar as written, without a trailing comment. A `#` inside quotes is not a comment. */
function bareSpelling(raw: string): string {
  let quote = ''
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (quote) {
      if (char === '\\' && quote === '"') { index += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '#') return raw.slice(0, index).trim()
  }
  return raw.trim()
}

type Frontmatter = { frontmatter: string; body: string }

/** The frontmatter between a `fence` line at the very start and the next `fence` line (CR LF read
 *  as LF): null when the text doesn't open with the fence, 'unclosed' when no closing fence follows. */
function splitFencedFrontmatter(text: string, fence: '+++' | '---'): Frontmatter | null | 'unclosed' {
  const raw = decodeVaultText(text)
  if (!raw.startsWith(`${fence}\n`) && !raw.startsWith(`${fence}\r\n`)) return null
  const normalized = raw.replace(/\r\n?/gu, '\n')
  const open = fence.length + 1
  const end = normalized.indexOf(`\n${fence}\n`, fence.length)
  if (end < 0) {
    return normalized.endsWith(`\n${fence}`) ? { frontmatter: normalized.slice(open, -open), body: '' } : 'unclosed'
  }
  return {
    frontmatter: end < open ? '' : normalized.slice(open, end),
    body: normalized.slice(end + open + 1),
  }
}

/** A Markdown object's `+++` TOML frontmatter and body; null when the text has no frontmatter.
 *  Every vault object read starts here, so it refuses (VaultFileRefusedError) a file over
 *  `maxVaultObjectBytes` and a note with a closed YAML `---` header (D11: no YAML reader). Throws when the frontmatter is not closed. */
export function splitTomlFrontmatter(text: string): Frontmatter | null {
  assertVaultObjectSize(text)
  assertNoYamlHeader(text)
  const split = splitFencedFrontmatter(text, '+++')
  if (split === 'unclosed') throw new Error('TOML frontmatter was not closed.')
  return split
}

/** A note's `---` YAML frontmatter text and body, for the refusal above. Null when there is
 *  none, and when the opening `---` is never closed: Markdown reads that line as a rule, so the
 *  whole text is the body. */
export function splitYamlFrontmatter(text: string): Frontmatter | null {
  const split = splitFencedFrontmatter(text, '---')
  return split === 'unclosed' ? null : split
}
