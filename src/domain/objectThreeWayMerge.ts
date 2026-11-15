import { compareCodePoints } from './compareCodePoints'
import { maxMergeTextBytes } from './limits'
import { fallbackMergePolicy, kindMergePolicies, type KindMergePolicy, type MergeStrategy, type RowMergePolicy } from './mergePolicy.generated'
import { normalizeWorkspaceObject } from './objectSchemas'
import type { ObjectKind, WorkspaceObject } from './types'
import { scalarText } from './scalarText'
import { utf8ByteLength } from './utf8ByteLength'
import { isStringArray } from './unknownText'
import { markdownTextLines } from './markdownLineEndings'
import { uniqueSorted } from './uniqueSorted'

/**
 * Three-way merge for the vault save boundary: `base` is the file text the
 * in-app copy was based on, `remote` is what is on disk now (external editor,
 * sync, another window), `local` is what the app wants to write.
 *
 * Objects merge field by field by the shared merge policy
 * (the kind files' merge rules, generated into mergePolicy.generated.ts);
 * free-text fields (bodies, transcripts, titles) fall back to a line-level diff3.
 * Anything that cannot be merged without dropping one side's change is reported
 * as a conflict — the caller must then leave the file untouched.
 */

/** Why a field conflicts when it is not the plain "both sides changed it": a text value over `maxMergeTextBytes` is never diffed. */
export type ConflictFieldReason = 'text-too-large'

export type TextMergeResult = { clean: true; text: string } | { clean: false; reason?: ConflictFieldReason }

export type ObjectMergeResult =
  | { status: 'merged'; object: WorkspaceObject }
  | { status: 'conflict'; fields: string[] }

type Hunk = { baseStart: number; baseEnd: number; sideStart: number; sideEnd: number }
type Side = 'local' | 'remote'
type TaggedHunk = { side: Side; hunk: Hunk }

// Bound the LCS table (4M cells ≈ 16 MB); larger unmatched regions are reported
// as conflicts instead of stalling the renderer.
const maxLcsCells = 4_000_000

/** LCS cells one text merge may fill over all its regions (lines, then words); past it the
 *  whole merge conflicts. */
const maxTotalLcsCells = 16_000_000

/** The cells left for one `mergeText3`; `exceeded` is sticky, so a merge that ran out
 *  conflicts as a whole (never a partial result that depends on which side diffed first). */
type LcsBudget = { remaining: number; exceeded: boolean }

function diffHunks(base: readonly string[], side: readonly string[], budget: LcsBudget): Hunk[] | null {
  let prefix = 0
  while (prefix < base.length && prefix < side.length && base[prefix] === side[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < base.length - prefix
    && suffix < side.length - prefix
    && base[base.length - 1 - suffix] === side[side.length - 1 - suffix]
  ) suffix += 1
  const a = base.slice(prefix, base.length - suffix)
  const b = side.slice(prefix, side.length - suffix)
  if (a.length === 0 && b.length === 0) return []
  if (a.length * b.length > maxLcsCells) return null
  if (a.length * b.length > budget.remaining) {
    budget.exceeded = true
    return null
  }
  budget.remaining -= a.length * b.length
  const n = a.length
  const m = b.length
  const width = m + 1
  const lcs = new Uint32Array((n + 1) * width)
  const cell = (index: number) => lcs[index] ?? 0
  // Stryker disable next-line ArithmeticOperator: equivalent — starting at row n + 1 only writes past the typed array (ignored); row n stays 0
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        lcs[i * width + j] = cell((i + 1) * width + j + 1) + 1
        continue
      }
      // Stryker disable next-line ArithmeticOperator,MethodExpression: equivalent — a wrong LCS length still backtracks to a valid edit script; 200k random small three-way merges gave identical results
      lcs[i * width + j] = Math.max(cell((i + 1) * width + j), cell(i * width + j + 1))
    }
  }
  const hunks: Hunk[] = []
  let open: Hunk | null = null
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (open) hunks.push(open)
      open = null
      i += 1
      j += 1
      continue
    }
    if (!open) open = { baseStart: prefix + i, baseEnd: prefix + i, sideStart: prefix + j, sideEnd: prefix + j }
    if (j < m && (i >= n || cell(i * width + j + 1) >= cell((i + 1) * width + j))) {
      j += 1
      open.sideEnd = prefix + j
    } else {
      i += 1
      open.baseEnd = prefix + i
    }
  }
  if (open) hunks.push(open)
  return hunks
}

/** The text of base token `index` where a side left it unchanged (`side` = whose content is
 *  being built; none = both sides left it). */
type UnchangedText = (index: number, side?: Side) => string

function sideContent(baseText: UnchangedText, side: Side, lines: readonly string[], hunks: readonly Hunk[], start: number, end: number) {
  const result: string[] = []
  let position = start
  for (const hunk of hunks) {
    for (; position < hunk.baseStart; position += 1) result.push(baseText(position, side))
    result.push(...lines.slice(hunk.sideStart, hunk.sideEnd))
    position = hunk.baseEnd
  }
  for (; position < end; position += 1) result.push(baseText(position, side))
  return result
}

/** For each base token, its index in `side` when the side left it unchanged (outside every
 *  hunk), else -1. */
function unchangedIndexes(baseLength: number, hunks: readonly Hunk[]) {
  const indexes = new Int32Array(baseLength).fill(-1)
  let position = 0
  let offset = 0
  for (const hunk of hunks) {
    for (; position < hunk.baseStart; position += 1) indexes[position] = position + offset
    offset = hunk.sideEnd - hunk.baseEnd
    position = hunk.baseEnd
  }
  for (; position < baseLength; position += 1) indexes[position] = position + offset
  return indexes
}

/**
 * The text an unchanged line takes. Lines align modulo Markdown re-serialisation noise
 * (`equivalentLineKey`: bullet marker, trailing whitespace). A re-styled bullet stays noise
 * (the base text), but a side that only changed a line's trailing whitespace edited it — a
 * trailing-space hard break is data — so its text is kept; when both sides did, the code-point
 * smaller (as `orderedChunks` picks), so both devices write the same text.
 */
function unchangedLineText(base: readonly string[], local: readonly string[], remote: readonly string[], localHunks: readonly Hunk[], remoteHunks: readonly Hunk[]): UnchangedText {
  const localIndexes = unchangedIndexes(base.length, localHunks)
  const remoteIndexes = unchangedIndexes(base.length, remoteHunks)
  const trimEnd = (line: string) => line.trimEnd()
  const whitespaceEdit = (line: string | undefined, baseLine: string) => (
    line !== undefined && line !== baseLine && trimEnd(line) === trimEnd(baseLine) ? line : undefined
  )
  return (index, side) => {
    const baseLine = base[index] ?? ''
    const localIndex = localIndexes[index] ?? -1
    const remoteIndex = remoteIndexes[index] ?? -1
    const localLine = side !== 'remote' && localIndex >= 0 ? whitespaceEdit(local[localIndex], baseLine) : undefined
    const remoteLine = side !== 'local' && remoteIndex >= 0 ? whitespaceEdit(remote[remoteIndex], baseLine) : undefined
    if (localLine !== undefined && remoteLine !== undefined) return compareCodePoints(localLine, remoteLine) <= 0 ? localLine : remoteLine
    return localLine ?? remoteLine ?? baseLine
  }
}

function isSubsequence(small: readonly string[], big: readonly string[]) {
  let index = 0
  for (const line of big) {
    if (index < small.length && small[index] === line) index += 1
  }
  return index === small.length
}

function lineCounts(lines: readonly string[]) {
  const counts = new Map<string, number>()
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1)
  return counts
}

/** True when `bigger` already contains all of `smaller`'s edit of `baseChunk`:
 *  every line `smaller` added (in order), and none of the base lines it removed.
 *  Taking `bigger` then keeps both sides' changes (e.g. the in-app copy had
 *  already picked up the external edit before the user typed more). */
function includesEdit(baseChunkLines: readonly string[], biggerLines: readonly string[], smallerLines: readonly string[], budget: LcsBudget) {
  // Compare modulo markdown re-serialisation noise (bullet marker, trailing
  // spaces): the rich editor rewrites "- [ ] x" as "* [ ] x" once it adopts a body.
  const baseChunk = baseChunkLines.map(equivalentLineKey)
  const bigger = biggerLines.map(equivalentLineKey)
  const smaller = smallerLines.map(equivalentLineKey)
  const hunks = diffHunks(baseChunk, smaller, budget)
  if (!hunks) return false
  const added = hunks.flatMap((hunk) => smaller.slice(hunk.sideStart, hunk.sideEnd))
  // Stryker disable next-line MethodExpression: equivalent — every base line of a region both sides changed is one some side removed (no difference in 200k random merges)
  const removed = hunks.flatMap((hunk) => baseChunk.slice(hunk.baseStart, hunk.baseEnd))
  if (!isSubsequence(added, bigger)) return false
  const smallerCounts = lineCounts(smaller)
  const biggerCounts = lineCounts(bigger)
  return removed.every((line) => (biggerCounts.get(line) ?? 0) <= (smallerCounts.get(line) ?? 0))
}

function equivalentLineKey(line: string) {
  return line.replace(/^(\s*)[-*+](\s+)/u, '$1-$2').trimEnd()
}

function isInsertion(hunk: Hunk) {
  return hunk.baseStart === hunk.baseEnd
}

type SequenceMergeOptions = {
  /** Both sides inserting at the same point keep both (in code-point order); otherwise unresolved. */
  keepBothSamePointInsertions: boolean
  /** First choice for a region both sides changed (e.g. one side already contains the other's edit); null = not applicable. */
  resolveOverlap: (baseChunk: string[], localChunk: string[], remoteChunk: string[]) => string[] | null
  /** Last resort for a region whose edits really overlap; null = conflict. */
  resolveConflict?: (baseChunk: string[], localChunk: string[], remoteChunk: string[]) => string[] | null
  /** Tokens are aligned by a key coarser than their text (lines): keep a side's text for a
   *  token it left unchanged by key (`unchangedLineText`). */
  keepUnchangedText?: boolean
}

/** Applies every hunk of a region when no two of them overlap in the base (edits that only touch). */
function applyDisjointHunks(
  baseText: UnchangedText,
  sides: { local: readonly string[]; remote: readonly string[] },
  group: readonly TaggedHunk[],
  groupStart: number,
  groupEnd: number,
): string[] | null {
  const ordered = [...group].sort((left, right) => left.hunk.baseStart - right.hunk.baseStart
    || Number(isInsertion(right.hunk)) - Number(isInsertion(left.hunk)))
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]?.hunk
    const current = ordered[index]?.hunk
    if (!previous || !current) return null
    if (current.baseStart < previous.baseEnd) return null
    if (isInsertion(current) && isInsertion(previous) && current.baseStart === previous.baseStart) return null
  }
  const output: string[] = []
  let position = groupStart
  for (const { side, hunk } of ordered) {
    for (; position < hunk.baseStart; position += 1) output.push(baseText(position))
    output.push(...sides[side].slice(hunk.sideStart, hunk.sideEnd))
    position = hunk.baseEnd
  }
  for (; position < groupEnd; position += 1) output.push(baseText(position))
  return output
}

/** Two sides' versions of one region in a fixed order (code-point order of their text, then
 *  fewer lines first: `[]` and `['']` join the same), so a choice between them never depends
 *  on which side is local: two devices merging the same pair write the same text. */
function orderedChunks(left: string[], right: string[]): [string[], string[]] {
  const order = compareCodePoints(left.join('\n'), right.join('\n')) || Math.sign(left.length - right.length)
  return order <= 0 ? [left, right] : [right, left]
}

/**
 * diff3 over token sequences. Edits that overlap or touch form one region (as
 * in git); a region both sides edited is resolved, in order, by
 * `resolveOverlap`, by applying both sides' edits when they only touch (a
 * changed line next to an inserted or deleted one), by keeping both of two
 * same-point insertions (lines only, in code-point order), and finally by
 * `resolveConflict`. Symmetric: swapping local and remote gives the same text.
 */
function mergeSequences(
  base: readonly string[],
  local: readonly string[],
  remote: readonly string[],
  keys: { base: readonly string[]; local: readonly string[]; remote: readonly string[] },
  options: SequenceMergeOptions,
  budget: LcsBudget,
): string[] | null {
  const localHunks = diffHunks(keys.base, keys.local, budget)
  const remoteHunks = diffHunks(keys.base, keys.remote, budget)
  if (!localHunks || !remoteHunks) return null
  const baseText: UnchangedText = options.keepUnchangedText
    ? unchangedLineText(base, local, remote, localHunks, remoteHunks)
    : (index) => base[index] ?? ''
  const tagged: TaggedHunk[] = [
    ...localHunks.map((hunk) => ({ side: 'local' as const, hunk })),
    ...remoteHunks.map((hunk) => ({ side: 'remote' as const, hunk })),
  // Stable sort: at the same base position local hunks (listed first) stay ahead.
  ].sort((left, right) => left.hunk.baseStart - right.hunk.baseStart)

  const output: string[] = []
  let basePosition = 0
  let index = 0
  while (index < tagged.length) {
    const first = tagged[index]
    if (!first) break
    const group: TaggedHunk[] = [first]
    const groupStart = first.hunk.baseStart
    let groupEnd = first.hunk.baseEnd
    index += 1
    for (let next = tagged[index]; next && next.hunk.baseStart <= groupEnd; next = tagged[index]) {
      groupEnd = Math.max(groupEnd, next.hunk.baseEnd)
      group.push(next)
      index += 1
    }
    for (let position = basePosition; position < groupStart; position += 1) output.push(baseText(position))
    const localGroup = group.filter((entry) => entry.side === 'local').map((entry) => entry.hunk)
    const remoteGroup = group.filter((entry) => entry.side === 'remote').map((entry) => entry.hunk)
    const localChunk = sideContent(baseText, 'local', local, localGroup, groupStart, groupEnd)
    const remoteChunk = sideContent(baseText, 'remote', remote, remoteGroup, groupStart, groupEnd)
    if (remoteGroup.length === 0) {
      output.push(...localChunk)
    } else if (localGroup.length === 0) {
      output.push(...remoteChunk)
    } else {
      const baseChunk = base.slice(groupStart, groupEnd)
      const resolved = options.resolveOverlap(baseChunk, localChunk, remoteChunk)
        ?? applyDisjointHunks(baseText, { local, remote }, group, groupStart, groupEnd)
        ?? (options.keepBothSamePointInsertions && groupStart === groupEnd ? orderedChunks(localChunk, remoteChunk).flat() : null)
        ?? options.resolveConflict?.(baseChunk, localChunk, remoteChunk)
        ?? null
      if (!resolved) return null
      output.push(...resolved)
    }
    basePosition = groupEnd
  }
  for (let position = basePosition; position < base.length; position += 1) output.push(baseText(position))
  return output
}

const wordTokenPattern = /\n|[^\S\n]+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu

/** Word-level diff3 of one region both sides edited (e.g. the same line). */
function mergeWords(base: string, local: string, remote: string, budget: LcsBudget): string | null {
  // Stryker disable next-line ArrayDeclaration: equivalent — an empty side deletes the whole region, which overlaps any change the other side made (a conflict either way)
  const tokens = (text: string) => text.match(wordTokenPattern) ?? []
  const baseTokens = tokens(base)
  const localTokens = tokens(local)
  const remoteTokens = tokens(remote)
  const merged = mergeSequences(baseTokens, localTokens, remoteTokens, { base: baseTokens, local: localTokens, remote: remoteTokens }, {
    keepBothSamePointInsertions: false,
    // Stryker disable next-line StringLiteral: equivalent — word tokens are maximal runs, so equal token lists and equal joined text are the same test
    resolveOverlap: (_base, localChunk, remoteChunk) => (localChunk.join('') === remoteChunk.join('') ? localChunk : null),
  }, budget)
  return merged ? merged.join('') : null
}

export function mergeText3(base: string, local: string, remote: string): TextMergeResult {
  if (local === remote || remote === base) return { clean: true, text: local }
  if (local === base) return { clean: true, text: remote }
  // Size cap (a DoS bound): a value this large is never diffed.
  if ([base, local, remote].some((text) => utf8ByteLength(text, maxMergeTextBytes) > maxMergeTextBytes)) return { clean: false, reason: 'text-too-large' }
  const budget: LcsBudget = { remaining: maxTotalLcsCells, exceeded: false }
  const baseLines = markdownTextLines(base)
  const localLines = markdownTextLines(local)
  const remoteLines = markdownTextLines(remote)
  // Align lines modulo markdown re-serialisation (bullet marker, trailing spaces) so
  // an editor that rewrote every "- " as "* " does not make each list line a change.
  const merged = mergeSequences(baseLines, localLines, remoteLines, {
    base: baseLines.map(equivalentLineKey),
    local: localLines.map(equivalentLineKey),
    remote: remoteLines.map(equivalentLineKey),
  }, {
    keepBothSamePointInsertions: true,
    keepUnchangedText: true,
    resolveOverlap: (baseChunk, localChunk, remoteChunk) => {
      const sameLines = localChunk.map(equivalentLineKey).join('\n') === remoteChunk.map(equivalentLineKey).join('\n')
      const localHasBoth = sameLines || includesEdit(baseChunk, localChunk, remoteChunk, budget)
      const remoteHasBoth = sameLines || includesEdit(baseChunk, remoteChunk, localChunk, budget)
      if (localHasBoth && remoteHasBoth) return orderedChunks(localChunk, remoteChunk)[0]
      if (localHasBoth) return localChunk
      if (remoteHasBoth) return remoteChunk
      return null
    },
    // Both sides edited the same lines (typing racing an external edit): merge
    // word by word when their edits touch different words.
    resolveConflict: (baseChunk, localChunk, remoteChunk) => {
      if (baseChunk.length === 0) return null
      const words = mergeWords(baseChunk.join('\n'), localChunk.join('\n'), remoteChunk.join('\n'), budget)
      return words === null ? null : markdownTextLines(words)
    },
  }, budget)
  return merged && !budget.exceeded ? { clean: true, text: merged.join('\n') } : { clean: false }
}

// ─── Field rules: the kind files' merge rules ─────────────────────
//
// The one merge engine: the save boundary calls it here, and the Swift sync resolver runs this
// same code through JavaScriptCore (vaultFileMerge.ts, PoutineGitCore MergeEngine). The shared
// vectors in shared/contracts/merge/ run against both.

type FieldMap = Record<string, unknown>
type FieldMergeResult = { ok: true; value: unknown } | { ok: false; reason?: ConflictFieldReason }

/** The merge policy for a kind (or a file of no known kind: the object-base clocks only). */
export function kindMergePolicy(kind: string | null | undefined): KindMergePolicy {
  return (kind ? kindMergePolicies[kind] : undefined) ?? fallbackMergePolicy
}

/** A value's JSON with every object's keys sorted: two rows or inline tables that differ only
 *  in key order are the same value. A TOML date (`Date`) keeps its type as `date("<text>")`,
 *  which no JSON value is: a bare date and a quoted string of the same text differ, so a change
 *  from one to the other is a change, not "unchanged" (a text field is quoted, a date bare). */
export function canonicalJson(value: unknown): string {
  if (value instanceof Date) return `date(${JSON.stringify(value)})`
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort(compareCodePoints).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function sameValue(left: unknown, right: unknown) {
  return canonicalJson(left) === canonicalJson(right)
}

/** A TOML table: an object that is not an array and not a TOML date (`Date`, a leaf value). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
}

export { compareCodePoints }

const timestampPattern = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2}))?$/u

function daysFromCivil(year: number, month: number, day: number) {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yearOfEra = y - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

/** Milliseconds since the epoch of an RFC 3339 date-time (`2026-10-01T09:00:00Z`, with
 *  optional fraction and offset) or a date (`2026-10-01`, UTC midnight); null for anything
 *  else, including dates that don't exist. Every platform parses with this rule (one engine). */
export function parseTimestampMillis(text: string): number | null {
  const match = timestampPattern.exec(text)
  if (!match) return null
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, zone] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText ?? 0)
  const minute = Number(minuteText ?? 0)
  const second = Number(secondText ?? 0)
  const monthDays = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > (monthDays[month - 1] ?? 0) || hour > 23 || minute > 59 || second > 59) return null
  let offsetMinutes = 0
  if (zone && zone !== 'Z') {
    const offsetHours = Number(zone.slice(1, 3))
    const offsetRest = Number(zone.slice(4, 6))
    if (offsetHours > 23 || offsetRest > 59) return null
    offsetMinutes = (zone.startsWith('-') ? -1 : 1) * (offsetHours * 60 + offsetRest)
  }
  const millis = Number((fraction ?? '').slice(0, 3).padEnd(3, '0'))
  return ((daysFromCivil(year, month, day) * 24 + hour) * 60 + minute - offsetMinutes) * 60_000 + second * 1000 + millis
}

/** Total order over two clock values by the instant they name; equal instants (or two
 *  values that aren't times) fall back to the text, so every device picks the same side.
 *  A value that isn't a time sorts below one that is. */
export function compareTimestamps(left: string, right: string) {
  const leftTime = parseTimestampMillis(left)
  const rightTime = parseTimestampMillis(right)
  if (leftTime !== null && rightTime !== null && leftTime !== rightTime) return leftTime < rightTime ? -1 : 1
  if (leftTime !== null && rightTime === null) return 1
  if (leftTime === null && rightTime !== null) return -1
  return compareCodePoints(left, right)
}

/** A clock value's text: a TOML date (`Date`, spec reader) as its RFC 3339 text, else the scalar text. */
function clockText(value: unknown) {
  return value instanceof Date ? value.toISOString() : scalarText(value)
}

/** `latest` / `earliest`: the later (earlier) of the two values; a missing or empty side
 *  takes the other. Never a conflict. */
function pickClock(direction: 1 | -1, ours: unknown, theirs: unknown): unknown {
  const ourText = clockText(ours)
  const theirText = clockText(theirs)
  if (!ourText) return theirText ? theirs : undefined
  if (!theirText) return ours
  // The same instant written as a TOML date and as a quoted string has the same clock text: the
  // value's own TOML text breaks the tie, so both devices keep the same side.
  const order = compareTimestamps(ourText, theirText) || compareCodePoints(clockTieText(ours), clockTieText(theirs))
  return order * direction >= 0 ? ours : theirs
}

function clockTieText(value: unknown) {
  return value instanceof Date ? value.toISOString() : canonicalValueText(value)
}

/** Canonical text of a value for the clock-group tie-break (strings as basic strings,
 *  integers without a fraction), so both devices order the same values alike. */
function canonicalValueText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return JSON.stringify(value).replace(/\u007f/gu, '\\u007f')
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map(canonicalValueText).join(', ')}]`
  return JSON.stringify(value)
}

function isSet(value: unknown) {
  return value === undefined || isStringArray(value)
}

function setEqual(left: unknown, right: unknown) {
  if (left === undefined || right === undefined) return left === right
  if (!isStringArray(left) || !isStringArray(right)) return false
  const a = new Set(left)
  const b = new Set(right)
  return a.size === b.size && [...a].every((item) => b.has(item))
}

/** Three-way set merge: the base items both sides kept (in base order), then every item
 *  either side added (sorted by code point, so both devices write the same list). */
export function mergeStringSets(base: readonly string[], ours: readonly string[], theirs: readonly string[]) {
  const baseSet = new Set(base)
  const ourSet = new Set(ours)
  const theirSet = new Set(theirs)
  const removed = new Set(base.filter((item) => !ourSet.has(item) || !theirSet.has(item)))
  const result: string[] = []
  const seen = new Set<string>()
  const add = (item: string) => {
    if (removed.has(item) || seen.has(item)) return
    seen.add(item)
    result.push(item)
  }
  base.forEach(add)
  ;[...new Set([...ours, ...theirs])].filter((item) => !baseSet.has(item)).sort(compareCodePoints).forEach(add)
  return result
}

/** Options of one object merge. */
export type ObjectMergeOptions = {
  /** A recorded manual resolution of this field's two values (B1, synced data keyed by content):
   *  consulted for a field the sides changed differently, before the base decides. */
  resolve?: (field: string, ours: unknown, theirs: unknown) => { value: unknown } | undefined
  /** A virtual merge base (criss-cross histories): a field that would conflict takes this
   *  value instead, so the outer merge sees it changed on both sides. */
  unresolvedValue?: unknown
}

/**
 * One field by its kind-file merge strategy. `fallback` is a declared `scalar` field's schema
 * default: a side (or the base) without the field holds that value for every decision, so a
 * file that never wrote `pinned` and one that wrote `pinned = false` agree. When the sides
 * agree and only one wrote the value, the written one is kept.
 */
function mergeFieldValue(
  key: string,
  declared: MergeStrategy | undefined,
  base: unknown,
  ours: unknown,
  theirs: unknown,
  fallback: unknown,
  rows: RowMergePolicy | undefined,
  options: ObjectMergeOptions,
): FieldMergeResult {
  if (declared === 'latest') return { ok: true, value: pickClock(1, ours, theirs) }
  if (declared === 'earliest') return { ok: true, value: pickClock(-1, ours, theirs) }
  const allSets = isSet(base) && isSet(ours) && isSet(theirs)
  // An undeclared field merges as a set when every side holds a plain string list.
  const strategy = declared ?? (allSets && [base, ours, theirs].some(Array.isArray) ? 'set' : 'scalar')
  const set = strategy === 'set' && allSets
  const equal = set ? setEqual : sameValue
  const effective = (value: unknown) => (value === undefined && declared === 'scalar' ? fallback : value)
  if (equal(effective(ours), effective(theirs))) {
    if (ours === undefined || theirs === undefined) return { ok: true, value: ours ?? theirs }
    if (!set || sameValue(ours, theirs)) return { ok: true, value: ours }
    return { ok: true, value: mergeStringSets((base) ?? [], ours, theirs) }
  }
  // Someone resolved this exact pair of values: every device applies the same decision, before
  // the base decides (so a criss-cross re-merge converges too).
  const resolved = options.resolve?.(key, ours, theirs)
  if (resolved) return { ok: true, value: resolved.value }
  if (equal(effective(ours), effective(base))) return { ok: true, value: theirs }
  if (equal(effective(theirs), effective(base))) return { ok: true, value: ours }
  if (set && ours !== undefined && theirs !== undefined) {
    return { ok: true, value: mergeStringSets((base) ?? [], ours, theirs) }
  }
  if (strategy === 'text' && typeof ours === 'string' && typeof theirs === 'string' && (base === undefined || typeof base === 'string')) {
    const text = mergeText3(base ?? '', ours, theirs)
    return text.clean ? { ok: true, value: text.text } : { ok: false, reason: text.reason }
  }
  if (strategy === 'rows' && rows) return mergeRows(rows, base, ours, theirs)
  if (strategy === 'log') return mergeLog(ours, theirs)
  return { ok: false }
}

// ─── Append-only logs (`log`): a JSON array of entries stored as text ───────

/** A log's entries, or null when the value is not a JSON array (a missing value is empty). */
function logEntries(value: unknown): unknown[] | null {
  if (value === undefined || value === null || value === '') return []
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    // best-effort: a value that is not JSON is not a list
    return null
  }
}

/** An entry's identity: its `at` instant and `grade`, or the whole entry when it has no string `at`. */
function logEntryKey(entry: unknown): string {
  if (isPlainObject(entry) && typeof entry.at === 'string') return `${entry.at}\u0000${scalarText(entry.grade)}`
  return `\uffff${JSON.stringify(entry)}`
}

/** `log`: the union of both sides' entries keyed by (`at`, `grade`), sorted by `at` (an entry
 *  without one last, by its text), so every device writes the same log. An entry is never
 *  removed. A side that is not a JSON array conflicts: it is never overwritten. */
function mergeLog(ours: unknown, theirs: unknown): FieldMergeResult {
  const ourEntries = logEntries(ours)
  const theirEntries = logEntries(theirs)
  if (!ourEntries || !theirEntries) return { ok: false }
  const byKey = new Map<string, unknown>()
  for (const entry of [...ourEntries, ...theirEntries]) {
    const key = logEntryKey(entry)
    if (!byKey.has(key)) byKey.set(key, entry)
  }
  const merged = [...byKey.entries()].sort(([left], [right]) => compareCodePoints(left, right)).map(([, entry]) => entry)
  return { ok: true, value: JSON.stringify(merged) }
}

// ─── Arrays of tables (`[[rows]]`), merged row by row ───────────────────────

/** Rows by their key, in order; null when a row isn't a table or its key is missing or repeated. */
function rowsByKey(keyField: string, value: unknown): Map<string, FieldMap> | null {
  if (value === undefined) return new Map()
  if (!Array.isArray(value)) return null
  const rows = new Map<string, FieldMap>()
  for (const row of value) {
    if (!isPlainObject(row)) return null
    const key = row[keyField]
    if (typeof key !== 'string' || !key || rows.has(key)) return null
    rows.set(key, row)
  }
  return rows
}

/** The merged order of the surviving rows: both sides' moves and additions as one sequence
 *  merge (two additions at one place in code-point order); when moves cross, the side whose
 *  key list sorts first keeps its order, and rows it lacks follow in code-point order. */
function mergeRowOrder(base: readonly string[], ours: readonly string[], theirs: readonly string[], survivors: ReadonlySet<string>) {
  const kept = (keys: readonly string[]) => keys.filter((key) => survivors.has(key))
  const [baseKeys, ourKeys, theirKeys] = [kept(base), kept(ours), kept(theirs)]
  const budget: LcsBudget = { remaining: maxTotalLcsCells, exceeded: false }
  const merged = mergeSequences(baseKeys, ourKeys, theirKeys, { base: baseKeys, local: ourKeys, remote: theirKeys }, {
    keepBothSamePointInsertions: true,
    resolveOverlap: () => null,
  }, budget)
  if (merged && merged.length === survivors.size && new Set(merged).size === survivors.size && merged.every((key) => survivors.has(key))) return merged
  const [first] = orderedChunks([...ourKeys], [...theirKeys])
  const rest = [...survivors].filter((key) => !first.includes(key)).sort(compareCodePoints)
  return [...first, ...rest]
}

/** Rows added, removed or edited on different sides merge; a row both sides edited merges
 *  field by field (its fields' strategies and clock groups); a row removed on one side and edited
 *  on the other conflicts unless the policy says a removal wins (then it stays removed); a field
 *  conflict inside a row, or rows that can't be matched by key, conflict. */
function mergeRows(policy: RowMergePolicy, base: unknown, ours: unknown, theirs: unknown): FieldMergeResult {
  if (ours === undefined || theirs === undefined) return { ok: false }
  const baseRows = rowsByKey(policy.key, base)
  const ourRows = rowsByKey(policy.key, ours)
  const theirRows = rowsByKey(policy.key, theirs)
  if (!baseRows || !ourRows || !theirRows) return { ok: false }
  const rowPolicy: KindMergePolicy = { bodyField: null, fields: policy.fields, defaults: {}, clockGroups: policy.clockGroups ?? [], rows: {} }
  const merged = new Map<string, FieldMap>()
  const keys = new Set([...baseRows.keys(), ...ourRows.keys(), ...theirRows.keys()])
  for (const key of keys) {
    const baseRow = baseRows.get(key)
    const ourRow = ourRows.get(key)
    const theirRow = theirRows.get(key)
    if (!ourRow || !theirRow) {
      const kept = ourRow ?? theirRow
      if (!kept) continue
      if (!baseRow) merged.set(key, kept)
      else if (!sameValue(kept, baseRow) && !policy.removalWins) return { ok: false }
      continue
    }
    const fields = mergeObjectFields(rowPolicy, baseRow ?? {}, ourRow, theirRow)
    if (fields.conflicts.length > 0) return { ok: false }
    merged.set(key, fields.merged)
  }
  const order = mergeRowOrder([...baseRows.keys()], [...ourRows.keys()], [...theirRows.keys()], new Set(merged.keys()))
  return { ok: true, value: order.map((key) => merged.get(key)) }
}

/** A key as one segment of a dotted field name: a `.` or `\\` inside it is escaped, so a
 *  quoted TOML key holding a dot (`"127.0.0.1"`) stays one key. */
function fieldSegment(key: string) {
  return key.includes('.') || key.includes('\\') ? key.replace(/[\\.]/gu, (char) => `\\${char}`) : key
}

function fieldSegments(name: string): string[] {
  if (!name.includes('\\')) return name.split('.')
  const segments: string[] = []
  let current = ''
  for (let index = 0; index < name.length; index += 1) {
    const char = name[index]
    if (char === '\\' && index + 1 < name.length) {
      current += name[index + 1]
      index += 1
    } else if (char === '.') {
      segments.push(current)
      current = ''
    } else {
      current += char
    }
  }
  segments.push(current)
  return segments
}

/** `[table]` values become dotted fields (`external.fetchedAt`): the names fields merge and conflict by. */
export function flattenTables(fields: FieldMap, prefix = ''): FieldMap {
  const flat: FieldMap = {}
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    const name = `${prefix}${fieldSegment(key)}`
    if (isPlainObject(value)) Object.assign(flat, flattenTables(value, `${name}.`))
    else Object.defineProperty(flat, name, { value, enumerable: true, writable: true, configurable: true })
  }
  return flat
}

/** Dotted fields back into `[table]` values. */
export function unflattenTables(flat: FieldMap): FieldMap {
  const fields: FieldMap = {}
  const set = (target: FieldMap, key: string, value: unknown) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
  for (const [key, value] of Object.entries(flat)) {
    const path = fieldSegments(key)
    let target = fields
    for (const segment of path.slice(0, -1)) {
      if (!isPlainObject(target[segment]) || !Object.hasOwn(target, segment)) set(target, segment, {})
      target = target[segment] as FieldMap
    }
    const last = path[path.length - 1]
    if (last !== undefined) set(target, last, value)
  }
  return fields
}

export type ObjectFieldMergeResult = {
  /** Every field at its merged value; a conflicting field keeps OUR value. */
  merged: FieldMap
  /** Fields both sides changed in a way the policy can't merge (sorted). */
  conflicts: string[]
  /** Why a conflicting field conflicts, where it is more than "both sides changed it" (only the fields that have a reason). */
  reasons?: Record<string, ConflictFieldReason>
  /** A virtual base only: the fields that hold `unresolvedValue` because they would conflict. */
  unresolved?: string[]
}

/** The field merge itself, over every field any side has — declared or not, so a field
 *  written by another app version, device or tool is merged, never dropped. Tables merge
 *  key by key. Symmetric: swapping `ours` and `theirs` gives the same fields. */
export function mergeObjectFields(policy: KindMergePolicy, base: FieldMap, ours: FieldMap, theirs: FieldMap, options: ObjectMergeOptions = {}): ObjectFieldMergeResult {
  const flatBase = flattenTables(base)
  const flatOurs = flattenTables(ours)
  const flatTheirs = flattenTables(theirs)
  const merged: FieldMap = { ...flatOurs }
  const conflicts: string[] = []
  const reasons: Record<string, ConflictFieldReason> = {}
  const grouped = new Set<string>()
  for (const group of policy.clockGroups) {
    const oursChanged = group.members.some((key) => !sameValue(flatOurs[key], flatBase[key]))
    const theirsChanged = group.members.some((key) => !sameValue(flatTheirs[key], flatBase[key]))
    const agree = group.members.every((key) => sameValue(flatOurs[key], flatTheirs[key]))
    if (!oursChanged || !theirsChanged || agree) continue
    const clock = compareTimestamps(clockText(flatOurs[group.clock]), clockText(flatTheirs[group.clock]))
    const signature = (side: FieldMap) => group.members.map((key) => canonicalValueText(side[key])).join('\u0000')
    const winner = clock > 0 || (clock === 0 && compareCodePoints(signature(flatOurs), signature(flatTheirs)) >= 0) ? flatOurs : flatTheirs
    for (const key of group.members) {
      grouped.add(key)
      if (winner[key] === undefined) delete merged[key]
      else merged[key] = winner[key]
    }
  }
  const keys = uniqueSorted([...Object.keys(flatBase), ...Object.keys(flatOurs), ...Object.keys(flatTheirs)])
  for (const key of keys) {
    if (grouped.has(key)) continue
    const result = mergeFieldValue(key, policy.fields[key], flatBase[key], flatOurs[key], flatTheirs[key], policy.defaults[key], policy.rows[key], options)
    if (!result.ok) {
      conflicts.push(key)
      if (result.reason) reasons[key] = result.reason
      continue
    }
    if (result.value === undefined) delete merged[key]
    else merged[key] = result.value
  }
  const conflicting = new Set(conflicts)
  const colliding = tableShapeCollisions(keys, merged, conflicting, flatOurs, flatTheirs)
  const shapeConflicts = [...colliding].filter((key) => !conflicting.has(key))
  if (options.unresolvedValue !== undefined) {
    // A virtual base: a field the bases disagree on holds the unknown marker; of a key that is
    // both a plain value and a table, the plain key holds it and the table keys are dropped.
    for (const key of conflicts) merged[key] = options.unresolvedValue
    for (const key of shapeConflicts) {
      if ([...colliding].some((other) => key.startsWith(`${other}.`))) delete merged[key]
      else merged[key] = options.unresolvedValue
    }
    return { merged: unflattenTables(merged), conflicts: [], unresolved: conflicts }
  }
  for (const key of shapeConflicts) {
    if (flatOurs[key] === undefined) delete merged[key]
    else merged[key] = flatOurs[key]
  }
  return { merged: unflattenTables(merged), conflicts: uniqueSorted([...conflicts, ...shapeConflicts]), ...(Object.keys(reasons).length > 0 ? { reasons } : {}) }
}

/** Keys that merged into a plain value AND a table of the same name (one side made `meta` a
 *  string, the other added `meta.b`): no file can hold both, so writing either would drop the
 *  other side's value. Every such key conflicts (and keeps our value). A conflicting key counts
 *  with either side's value, so the answer is the same whichever side is ours. Returns every
 *  colliding key, conflicting ones included. */
function tableShapeCollisions(keys: readonly string[], merged: FieldMap, conflicting: ReadonlySet<string>, ours: FieldMap, theirs: FieldMap): Set<string> {
  const present = keys.filter((key) => (conflicting.has(key) ? ours[key] !== undefined || theirs[key] !== undefined : merged[key] !== undefined))
  const colliding = new Set<string>()
  for (const key of present) {
    const nested = present.filter((other) => other.startsWith(`${key}.`))
    if (nested.length === 0) continue
    colliding.add(key)
    nested.forEach((other) => colliding.add(other))
  }
  return colliding
}

export function mergeObjectRevisions(
  kind: ObjectKind,
  base: WorkspaceObject,
  local: WorkspaceObject,
  remote: WorkspaceObject,
  options: { preferLocalOnConflict?: boolean } = {},
): ObjectMergeResult {
  const normalize = (object: WorkspaceObject) => normalizeWorkspaceObject(kind, object as unknown as Record<string, unknown>) as unknown as FieldMap
  const { merged, conflicts } = mergeObjectFields(kindMergePolicy(kind), normalize(base), normalize(local), normalize(remote))
  return conflicts.length > 0 && !options.preferLocalOnConflict
    ? { status: 'conflict', fields: conflicts }
    : { status: 'merged', object: merged as unknown as WorkspaceObject }
}
