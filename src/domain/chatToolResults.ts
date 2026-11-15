import { chatToolObjectKinds, chatToolPageMax, chatToolReadDefaultChars, chatToolReadMaxChars, chatToolTextCap } from './chatToolDefinitions'
import { objectReferenceUrl } from './objectReferenceLinks'
import { vaultPathForObject } from './objectSchemas'
import type { ObjectKind } from './types'
import { markdownTextLines } from './markdownLineEndings'
import { clamp } from './clamp'
import { nowDate } from './dateKeys'

/** Appended to the last tool results when the model is still calling tools on round 8. */
export const chatToolRoundLimitLine = 'The tool round limit was reached.'

export function chatToolProvenance(tool: string, approvalId?: string, at = nowDate().toISOString()) {
  return {
    tool,
    at,
    ...(approvalId ? { approvalId } : {}),
  }
}

/** A read that did not run. No count: a zero would look like a successful empty search. */
export function chatToolReadFailure(tool: string, error: string) {
  return {
    ok: false as const,
    error,
    items: [] as unknown[],
    provenance: chatToolProvenance(tool),
  }
}

export function chatToolLoadingError(): string {
  return 'The read model is still loading.'
}

export function chatToolPageLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' && Number.isInteger(value) ? value : fallback
  return clamp(parsed, 1, chatToolPageMax)
}

export function chatToolPageOffset(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

/** A short page ends the result, so the total is the offset plus the rows. A full page has no known total. */
export function chatToolSearchCounts(rowCount: number, limit: number, offset: number): { totalCount: number; matchedCount: number } | { truncated: true } {
  if (rowCount < limit) {
    const totalCount = offset + rowCount
    return { totalCount, matchedCount: totalCount }
  }
  return { truncated: true }
}

export type ChatToolArchive = 'active' | 'withArchived' | 'archived'

export function chatToolArchive(value: unknown, fallback: ChatToolArchive = 'active'): ChatToolArchive {
  return value === 'active' || value === 'withArchived' || value === 'archived' ? value : fallback
}

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/u

/** A list row's flag, as the read model stores it (0/1) or as a boolean. */
function rowFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 0 || value === 1) return value === 1
  return undefined
}

/** A row's urgent flag, status and due date, when its kind has them (tasks): a list puts pinned, then urgent
 *  rows first, then the sort. Read from the row's stored fields, so no kind is named here (KIND-2). */
function listStateFields(row: Record<string, unknown>): { urgent?: boolean; status?: string; dueDate?: string } {
  const stored = row.fields && typeof row.fields === 'object' ? row.fields as Record<string, unknown> : {}
  const urgent = rowFlag(row.urgent ?? stored.urgent)
  const status = row.status ?? stored.status
  const dueDate = row.dueDate ?? stored.dueDate
  return {
    ...(urgent === undefined ? {} : { urgent }),
    ...(typeof status === 'string' && status ? { status } : {}),
    ...(typeof dueDate === 'string' && isoDatePattern.test(dueDate) ? { dueDate } : {}),
  }
}

/** Summary row for list_objects. Title falls back to the name, then the id. `pinned` (and a task's `urgent`)
 *  are returned because the list orders by them before the requested sort. */
export function chatToolListItem(tool: string, row: Record<string, unknown>, kind: string) {
  const id = typeof row.id === 'string' ? row.id : ''
  const title = typeof row.title === 'string' ? row.title : typeof row.name === 'string' ? row.name : id
  const pinned = rowFlag(row.pinned)
  return {
    id,
    title,
    ...(pinned === undefined ? {} : { pinned }),
    ...listStateFields(row),
    ...chatToolRowFields(tool, {
      id,
      kind,
      path: typeof row.path === 'string' ? row.path : undefined,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
    }),
  }
}

/** What a chat tool answers the model when the vault index can't list `kind` (no read-model jargon, SE8). */
export function chatToolUnavailableError(kind: string): string {
  return `The vault index can't list ${kind} records right now.`
}

export function capChatToolText(text: string): { text: string; truncated: boolean } {
  if (text.length <= chatToolTextCap) return { text, truncated: false }
  return { text: text.slice(0, chatToolTextCap), truncated: true }
}

/**
 * Shorten a tool payload by dropping list items (Z10). The result stays JSON.
 * A payload with no item list is a complete refusal, never a sliced document.
 */
export function pageToolResultText(text: string, cap: number): string {
  if (text.length <= cap) return text
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>
    if (Array.isArray(record.items)) {
      const offset = typeof record.offset === 'number' && record.offset > 0 ? record.offset : 0
      const items = record.items.slice()
      while (items.length > 0) {
        items.pop()
        const paged = JSON.stringify({ ...record, items, truncated: true, nextCursor: offset + items.length })
        if (paged.length <= cap) return paged
      }
      const empty = JSON.stringify({ ...record, items: [], truncated: true, nextCursor: offset })
      if (empty.length <= cap) return empty
    }
  }
  return JSON.stringify({
    ok: false,
    truncated: true,
    nextCursor: null,
    error: 'The tool result is larger than one page and has no item list to shorten.',
  })
}

/** Drop whole MCP content items until the JSON fits. One oversized item is omitted, not sliced. */
export function pageMcpContentItems(content: readonly unknown[], cap: number): { content: unknown[]; truncated: boolean; nextCursor: number | null } {
  if (JSON.stringify(content).length <= cap) return { content: [...content], truncated: false, nextCursor: null }
  const items = [...content]
  while (items.length > 0) {
    items.pop()
    if (JSON.stringify(items).length <= cap) return { content: items, truncated: true, nextCursor: items.length }
  }
  return { content: [], truncated: true, nextCursor: 0 }
}

function chatToolObjectPath(kind: string, id: string, path?: string): string {
  if (path) return path
  if (!kind || kind === 'chat') return ''
  return vaultPathForObject(kind as ObjectKind, id)
}

const snippetHiddenLine = /fsrs|intervalDays|enabledAt|runsOnDeviceId|lastReviewedAt|\blapses\b|\brepetitions\b/iu

/** @notObjectKind schedule command text stays out of search snippets */
const snippetOmittedKinds = new Set(['routine'])

/** Schedule commands and Learn scheduler fields stay out of the default snippet. */
/** read_object's page size: the caller's `maxChars` clamped to 1..chatToolReadMaxChars, else chatToolReadDefaultChars. */
export function chatToolReadPageChars(value: unknown): number {
  const parsed = typeof value === 'number' && Number.isInteger(value) ? value : chatToolReadDefaultChars
  return clamp(parsed, 1, chatToolReadMaxChars)
}

/** One text page (AI4): `pageChars` characters of `text` from `offset`, and where the next page starts (null at the end). */
export function chatToolTextPage(text: string, offset: number, pageChars: number = chatToolTextCap): { body: string; offset: number; nextOffset: number | null; totalChars: number } {
  const end = offset + pageChars
  return { body: text.slice(offset, end), offset, nextOffset: end < text.length ? end : null, totalChars: text.length }
}

export function chatToolSearchSnippet(kind: string, text: string): string {
  if (snippetOmittedKinds.has(kind)) return ''
  return markdownTextLines(text).filter((line) => !snippetHiddenLine.test(line)).join('\n').trim()
}

/** True for append_note. The argument is that tool's subject. */
export function isChatToolNoteKind(/** @notObjectKind append_note accepts a note */ kind: string | null): boolean {
  return kind === 'note'
}

/** True for complete_task and reassign_task. The argument is that tool's subject. */
export function isChatToolTaskKind(/** @notObjectKind complete_task and reassign_task accept a task */ kind: string | null): boolean {
  return kind === 'task'
}

export function chatToolKindError(kind: string, allowChat = false): string | null {
  if (allowChat && kind === 'chat') return null
  if ((chatToolObjectKinds as readonly string[]).includes(kind)) return null
  return `Unknown kind "${kind}".`
}

export function chatToolRowFields(tool: string, row: { id: string; kind?: string; path?: string; createdAt?: string; updatedAt?: string }, approvalId?: string) {
  const kind = row.kind ?? ''
  return {
    kind,
    path: chatToolObjectPath(kind, row.id, row.path),
    createdAt: row.createdAt ?? '',
    updatedAt: row.updatedAt ?? '',
    url: objectReferenceUrl(row.id),
    provenance: chatToolProvenance(tool, approvalId),
  }
}
