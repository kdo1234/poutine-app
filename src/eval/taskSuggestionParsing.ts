import { dump, load } from 'js-yaml'
import { isPoutineId } from '../domain/ids'
import type { TranscriptTaskSuggestion, TranscriptTaskSuggestionStatus } from '../domain/types'
import { unknownScalarText } from '../domain/unknownText'
import { foldSearch } from '../domain/textFold'
import { blankRunEnd, fencedBodies, firstAtLineStart, isLineBreak, textAfterLeadingBlank } from '../domain/textSpans.ts'
import { errorMessage } from '../domain/errors.ts'

export type EvalExtractionParseResult = {
  actual: TranscriptTaskSuggestion[]
  parseStatus: string
  parseError?: string
}

type TaskSuggestionDraftParseOptions = {
  allowEmptyTitle?: boolean
}

export function formatTaskSuggestion(input: TranscriptTaskSuggestion) {
  return dump({
    title: input.title,
    assignees: input.assignees,
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.dueDateEvidence ? { dueDateEvidence: input.dueDateEvidence } : {}),
    urgent: input.urgent,
  }, { lineWidth: -1, noRefs: true, sortKeys: false }).trim()
}

export function formatTaskSuggestions(input: TranscriptTaskSuggestion[]) {
  if (input.length === 0) return ''
  return dump(input.map((suggestion) => ({
    title: suggestion.title,
    assignees: suggestion.assignees,
    ...(suggestion.dueDate ? { dueDate: suggestion.dueDate } : {}),
    ...(suggestion.dueDateEvidence ? { dueDateEvidence: suggestion.dueDateEvidence } : {}),
    urgent: suggestion.urgent,
    ...(suggestion.status ? { status: suggestion.status } : {}),
    ...(suggestion.extractedTitle ? { extractedTitle: suggestion.extractedTitle } : {}),
  })), { lineWidth: -1, noRefs: true, sortKeys: false }).trim()
}

function taskSuggestionStatus(value: unknown): TranscriptTaskSuggestionStatus | undefined {
  return value === 'dismissed' || value === 'created' ? value : undefined
}

function normalizeTaskSuggestionInput(input: unknown, options: TaskSuggestionDraftParseOptions = {}): TranscriptTaskSuggestion | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const value = input as Record<string, unknown>
  const title = unknownScalarText(value.title).trim()
  if (!title && !options.allowEmptyTitle) return null
  const assigneeValues = Array.isArray(value.assignees) ? value.assignees : []
  const assignees = assigneeValues
    .map(String)
    .map((item) => item.trim())
    .filter((item) => isPoutineId(item, 'person'))
  const rawDueDateText = unknownScalarText(value.dueDate).trim()
  const rawDueDate = value.dueDate == null || rawDueDateText === ''
    ? undefined
    : typeof value.dueDate === 'string'
      ? rawDueDateText
      : undefined
  const dueDate = rawDueDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDueDate) ? rawDueDate : undefined
  const dueDateEvidence = unknownScalarText(value.dueDateEvidence).trim()
  const status = taskSuggestionStatus(value.status)
  const extractedTitle = unknownScalarText(value.extractedTitle).trim()
  return {
    title,
    assignees,
    ...(dueDate ? { dueDate } : {}),
    ...(dueDateEvidence ? { dueDateEvidence } : {}),
    urgent: value.urgent === true,
    ...(status ? { status } : {}),
    ...(extractedTitle ? { extractedTitle } : {}),
  }
}

export function parseTaskSuggestionDraft(text: string, options: TaskSuggestionDraftParseOptions = {}): TranscriptTaskSuggestion[] {
  try {
    if (!text.trim()) return []
    const parsed = load(text)
    if (!Array.isArray(parsed)) return []
    return parsed.map((item) => normalizeTaskSuggestionInput(item, options)).filter((suggestion): suggestion is TranscriptTaskSuggestion => Boolean(suggestion))
  } catch {
    for (const candidate of repairedTaskSuggestionYamlCandidates(text)) {
      try {
        const parsed = load(candidate)
        if (!Array.isArray(parsed)) continue
        const suggestions = parsed.map((item) => normalizeTaskSuggestionInput(item, options)).filter((suggestion): suggestion is TranscriptTaskSuggestion => Boolean(suggestion))
        if (suggestions.length > 0 || candidate.trim() === '[]') return suggestions
      } catch {
        // best-effort: try the next repair candidate.
      }
    }
    return []
  }
}

/** The suggestions still offered (shown in the list); indexes below count these only. */
export function activeTaskSuggestions(suggestions: TranscriptTaskSuggestion[]) {
  return suggestions.filter((suggestion) => !suggestion.status)
}

function activeSuggestionPosition(suggestions: TranscriptTaskSuggestion[], activeIndex: number) {
  let seen = -1
  return suggestions.findIndex((suggestion) => !suggestion.status && ++seen === activeIndex)
}

/** Replaces the `activeIndex`-th offered suggestion; an edited title keeps the extractor's title as its dedupe key. */
export function replaceTaskSuggestionAt(text: string, activeIndex: number, nextSuggestion: TranscriptTaskSuggestion) {
  const suggestions = parseTaskSuggestionDraft(text, { allowEmptyTitle: true })
  const position = activeSuggestionPosition(suggestions, activeIndex)
  if (position < 0) return formatTaskSuggestions(suggestions)
  const previous = suggestions[position]
  if (!previous) return formatTaskSuggestions(suggestions)
  const extractedTitle = previous.extractedTitle || (previous.title !== nextSuggestion.title ? previous.title : '')
  const { status: _status, extractedTitle: _extractedTitle, ...next } = nextSuggestion
  void _status
  void _extractedTitle
  suggestions[position] = { ...next, ...(extractedTitle ? { extractedTitle } : {}) }
  return formatTaskSuggestions(suggestions)
}

/** Marks the `activeIndex`-th offered suggestion dismissed or created; it stays in the file so it is never offered again. */
export function resolveTaskSuggestionAt(text: string, activeIndex: number, status: TranscriptTaskSuggestionStatus) {
  const suggestions = parseTaskSuggestionDraft(text, { allowEmptyTitle: true })
  const position = activeSuggestionPosition(suggestions, activeIndex)
  if (position < 0) return formatTaskSuggestions(suggestions)
  const target = suggestions[position]
  if (!target) return formatTaskSuggestions(suggestions)
  suggestions[position] = { ...target, status }
  return formatTaskSuggestions(suggestions)
}

function taskSuggestionKey(title: string) {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/**
 * A new extraction never replaces the list: it adds only suggestions whose title no
 * suggestion already holds, offered or resolved (dismissed, made into a task, or edited
 * from that title). Null when it adds nothing.
 */
export function mergeExtractedTaskSuggestions(existing: TranscriptTaskSuggestion[], extracted: TranscriptTaskSuggestion[]) {
  const known = new Set(existing.flatMap((suggestion) => [suggestion.title, suggestion.extractedTitle ?? ''].map(taskSuggestionKey).filter(Boolean)))
  const added: TranscriptTaskSuggestion[] = []
  for (const suggestion of extracted) {
    const key = taskSuggestionKey(suggestion.title)
    if (!key || known.has(key)) continue
    known.add(key)
    const { status: _status, extractedTitle: _extractedTitle, ...offered } = suggestion
    void _status
    void _extractedTitle
    added.push(offered)
  }
  return added.length > 0 ? [...existing, ...added] : null
}

function parseSingleTaskSuggestionDraft(text: string) {
  try {
    return normalizeTaskSuggestionInput(load(text))
  } catch {
    // best-effort: a suggestion that does not parse is skipped
    return null
  }
}

export function yamlArrayFromModelText(text: string) {
  const fenced = fencedBodies(text, /```(?:ya?ml)?\s*/gi)[0]
  const candidate = fenced ?? text
  return candidate.trim()
}

function normalizeTaskSuggestionList(value: unknown): TranscriptTaskSuggestion[] | null {
  if (!Array.isArray(value)) return null
  return value.map((item) => normalizeTaskSuggestionInput(item)).filter((suggestion): suggestion is TranscriptTaskSuggestion => Boolean(suggestion))
}

const isBlank = (char: string | undefined) => char !== undefined && /\s/u.test(char)

/** The last index in [from, to] where an m-flag `$` matches (the end of `text` or before a line break), or -1. */
function lastLineEnd(text: string, from: number, to: number): number {
  for (let at = to; at >= from; at--) if (at === text.length || isLineBreak(text[at])) return at
  return -1
}

/**
 * `text.replace(/\s*\]\s*$/m, '')` in one pass: the first `]` followed by blanks that reach a line end loses
 * the blanks before it and the blanks after it up to their last line end.
 */
export function firstCloseBracketRemoved(text: string): string {
  for (let close = text.indexOf(']'); close >= 0; close = text.indexOf(']', close + 1)) {
    const end = lastLineEnd(text, close + 1, blankRunEnd(text, close + 1))
    if (end < 0) continue
    let start = close
    while (start > 0 && isBlank(text[start - 1])) start--
    return text.slice(0, start) + text.slice(end)
  }
  return text
}

/**
 * `text.replace(/^\s*\{\s*$/gm, '')` for `{`, or `text.replace(/^\s*\}\s*,?\s*$/gm, '')` for `}`, in one pass: a
 * brace alone on a line (a `}` may carry one comma) goes with the blanks around it, where the blanks before it
 * start at the first line start in their run and those after it run to their last line end.
 */
export function braceLinesRemoved(text: string, brace: '{' | '}'): string {
  let out = ''
  let copied = 0
  let from = 0
  for (let at = text.indexOf(brace); at >= 0; at = text.indexOf(brace, Math.max(at + 1, from))) {
    let runStart = at
    while (runStart > from && isBlank(text[runStart - 1])) runStart--
    let start = -1
    for (let candidate = runStart; candidate <= at; candidate++) {
      if (candidate === 0 || isLineBreak(text[candidate - 1])) {
        start = candidate
        break
      }
    }
    if (start < 0) continue
    const afterBrace = blankRunEnd(text, at + 1)
    let end = -1
    if (brace === '}' && text[afterBrace] === ',') end = lastLineEnd(text, afterBrace + 1, blankRunEnd(text, afterBrace + 1))
    if (end < 0) end = lastLineEnd(text, at + 1, afterBrace)
    if (end < 0) continue
    out += text.slice(copied, start)
    copied = end
    from = end
  }
  return out + text.slice(copied)
}

function yamlishArrayCandidate(text: string) {
  const trimmed = text.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return ''
  // The opening `[` and the blanks after it (what `/^\s*\[\s*/m` removed, as the text starts with `[`).
  const opened = trimmed.slice(1).trimStart()
  return braceLinesRemoved(braceLinesRemoved(firstCloseBracketRemoved(opened), '{'), '}')
    .replace(/,\s*$/gm, '')
    .replace(/^ {4}/gm, '')
    .trim()
}

function parseTaskSuggestionYamlCandidate(text: string): TranscriptTaskSuggestion[] | null {
  const parsed = load(text)
  const direct = normalizeTaskSuggestionList(parsed)
  if (direct) return direct
  if (parsed && typeof parsed === 'object' && 'tasks' in parsed) {
    return normalizeTaskSuggestionList((parsed as { tasks?: unknown }).tasks)
  }
  const single = normalizeTaskSuggestionInput(parsed)
  return single ? [single] : null
}

function fencedYamlCandidates(text: string) {
  return fencedBodies(text, /```(?:ya?ml|plaintext)?\s*/gi).map((body) => body.trim())
}

/** The groups of `/^(\s*)-\s+-\s+(.+)$/` (indent, item), read without retrying the item at every blank. */
export function doubleListMarkerParts(line: string): [string, string] | null {
  const head = /^(\s*)-\s+-/.exec(line)
  const item = head ? textAfterLeadingBlank(line.slice(head[0].length)) : null
  return head && item !== null ? [head[1] ?? '', item] : null
}

/** The groups of `/^(\s*)([A-Za-z][\w-]*)\s*:\s*-\s+(.+)$/` (indent, key, item), read the same way. */
export function inlineSequenceParts(line: string): [string, string, string] | null {
  const head = /^(\s*)([A-Za-z][\w-]*)\s*:\s*-/.exec(line)
  const item = head ? textAfterLeadingBlank(line.slice(head[0].length)) : null
  return head && item !== null ? [head[1] ?? '', head[2] ?? '', item] : null
}

function repairTaskSuggestionYaml(text: string) {
  const lines = text.split(/\r?\n/)
  const repaired: string[] = []
  for (const line of lines) {
    const doubleListMarker = doubleListMarkerParts(line)
    if (doubleListMarker) {
      repaired.push(`${doubleListMarker[0]}- ${doubleListMarker[1]}`)
      continue
    }
    const sameLineSequence = inlineSequenceParts(line)
    if (sameLineSequence) {
      const [indent, key, value] = sameLineSequence
      repaired.push(`${indent}${key}:`)
      repaired.push(`${indent}  - ${(value ?? '').trim()}`)
      continue
    }
    const unquotedIsoDate = line.match(/^(\s*dueDate\s*:\s*)(\d{4}-\d{2}-\d{2})(\s*)$/)
    if (unquotedIsoDate) {
      repaired.push(`${unquotedIsoDate[1]}"${unquotedIsoDate[2]}"${unquotedIsoDate[3]}`)
      continue
    }
    repaired.push(line)
  }
  return removeDuplicateTaskMappingKeys(repaired).join('\n').trim()
}

function removeDuplicateTaskMappingKeys(lines: string[]) {
  const nextLines = [...lines]
  const removable = new Set<number>()
  for (let index = 0, step = 1; index < nextLines.length; index += step, step = 1) {
    const itemStart = (nextLines[index] ?? '').match(/^(\s*)-\s+[A-Za-z][\w-]*\s*:/)
    if (!itemStart) continue
    const itemIndent = (itemStart[1] ?? '').length
    let end = index + 1
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- itemIndent is computed from matched whitespace length.
    while (end < nextLines.length && !new RegExp(`^\\s{${itemIndent}}-\\s+[A-Za-z][\\w-]*\\s*:`).test(nextLines[end] ?? '')) end += 1
    const seen = new Set<string>()
    for (let lineIndex = end - 1; lineIndex >= index; lineIndex -= 1) {
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- itemIndent is computed from matched whitespace length.
      const startKey = (nextLines[lineIndex] ?? '').match(new RegExp(`^\\s{${itemIndent}}-\\s+([A-Za-z][\\w-]*)\\s*:`))
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- itemIndent is computed from matched whitespace length.
      const fieldKey = (nextLines[lineIndex] ?? '').match(new RegExp(`^\\s{${itemIndent + 2}}([A-Za-z][\\w-]*)\\s*:`))
      const key = startKey?.[1] ?? fieldKey?.[1] ?? ''
      if (!key) continue
      if (!seen.has(key)) {
        seen.add(key)
        continue
      }
      removable.add(lineIndex)
      for (let childIndex = lineIndex + 1; childIndex < end; childIndex += 1) {
        if (/^\s*$/.test(nextLines[childIndex] ?? '')) {
          removable.add(childIndex)
          continue
        }
        const childIndent = (nextLines[childIndex] ?? '').match(/^(\s*)/)?.[1]?.length ?? 0
        if (childIndent <= itemIndent + 2) break
        removable.add(childIndex)
      }
    }
    step += end - index - 1
  }
  return nextLines.filter((_, index) => !removable.has(index))
}

function repairedTaskSuggestionYamlCandidates(text: string) {
  const seen = new Set<string>()
  const baseCandidates = [
    text.trim(),
    ...fencedYamlCandidates(text),
    ...[text.trim(), ...fencedYamlCandidates(text)].map(yamlishArrayCandidate).filter(Boolean),
  ]
  const repaired = baseCandidates
    .map(repairTaskSuggestionYaml)
    .filter((candidate) => candidate && candidate !== text.trim())
    .filter((candidate) => {
      if (seen.has(candidate)) return false
      seen.add(candidate)
      return true
    })
  return repaired
}

export function parseEvalExtractionOutput(text: string): EvalExtractionParseResult {
  const raw = text.trim()
  if (!raw) return { actual: [], parseStatus: 'empty response' }
  let lastError = ''
  const fenced = fencedYamlCandidates(raw)
  const candidates = [
    raw,
    ...fenced,
    ...[raw, ...fenced].map(yamlishArrayCandidate).filter(Boolean),
  ]
  const listStart = firstAtLineStart(raw, /-\s+title\s*:/g, '\n')?.lineStart ?? -1
  if (listStart >= 0) candidates.push(raw.slice(listStart).trim())
  for (const candidate of candidates) {
    try {
      const parsed = parseTaskSuggestionYamlCandidate(candidate)
      if (parsed) {
        const status = candidate.trim() === '[]'
          ? 'literal []'
          : firstAtLineStart(candidate, /tasks\s*:/g)
            ? 'tasks wrapper recovered'
            : candidate !== raw
              ? 'fenced YAML recovered'
              : 'parsed'
        return { actual: parsed, parseStatus: status }
      }
    } catch (error) {
      lastError = errorMessage(error)
    }
  }
  for (const candidate of candidates.flatMap(repairedTaskSuggestionYamlCandidates)) {
    try {
      const parsed = parseTaskSuggestionYamlCandidate(candidate)
      if (parsed) return { actual: parsed, parseStatus: 'repaired YAML' }
    } catch (error) {
      lastError = errorMessage(error)
    }
  }
  return { actual: [], parseStatus: 'invalid YAML', parseError: lastError || 'No valid task YAML found.' }
}

export function validateEvalExtractionOutput(result: EvalExtractionParseResult) {
  const issues: string[] = []
  if (result.parseStatus === 'invalid YAML') issues.push(result.parseError || 'Invalid YAML.')
  if (result.parseStatus === 'empty response') issues.push('Empty response.')
  result.actual.forEach((task, index) => {
    if (!task.title.trim()) issues.push(`Task ${index + 1} is missing a title.`)
    task.assignees.forEach((assignee) => {
      if (!isPoutineId(assignee, 'person')) issues.push(`Task ${index + 1} has invalid assignee ${assignee}.`)
    })
    if (task.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)) issues.push(`Task ${index + 1} has invalid dueDate ${task.dueDate}.`)
    if (typeof task.urgent !== 'boolean') issues.push(`Task ${index + 1} has invalid urgent value.`)
  })
  return {
    validationStatus: issues.length === 0 ? 'valid' : 'invalid',
    validationIssues: issues,
  }
}

export function normalizeEvalText(value: string) {
  return foldSearch(value)
}

export function parseEvalGeneratedOutput(text: string): TranscriptTaskSuggestion[] {
  const yamlText = yamlArrayFromModelText(text)
  for (const candidate of [yamlText, yamlishArrayCandidate(yamlText)].filter(Boolean)) {
    const arrayOutput = parseTaskSuggestionDraft(candidate)
    if (arrayOutput.length > 0 || candidate.trim() === '[]') return arrayOutput
    const singleOutput = parseSingleTaskSuggestionDraft(candidate)
    if (singleOutput) return [singleOutput]
  }
  return []
}

export function parseEvalGeneratedInput(text: string) {
  return yamlArrayFromModelText(text).trim()
}
