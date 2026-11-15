/**
 * How the note body editor scales with the size of a note (PF7, FR12). Sizes are string
 * lengths (UTF-16 code units), the unit every editor path already has at hand.
 */
import { formatBytes } from './appLocale'

/** Notes up to this size commit typing after the base debounce. */
const largeNoteLength = 1_000_000
const baseCommitDelayMs = 300
const maxCommitDelayMs = 3_000

/**
 * The editor's commit wait for a body of `length` is the base wait, and over 1 MB that wait plus
 * 1 ms per KB, at most 3 s, so each commit (export, table restore, save, re-index) of a huge
 * note runs less often while typing.
 */
export function markdownCommitDelayMs(length: number): number {
  if (length <= largeNoteLength) return baseCommitDelayMs
  return Math.min(maxCommitDelayMs, baseCommitDelayMs + Math.ceil(length / 1_000))
}

/** Above this size a note opens as plain Markdown text instead of the rich editor (FR12). */
const plainTextNoteLength = 2_000_000

export function opensAsPlainText(body: string): boolean {
  return body.length > plainTextNoteLength
}

/** The note shown above a note opened as plain text. */
export function plainTextNoteNotice(length: number): string {
  return `This note is ${formatBytes(length, 1)}, so it opens as plain Markdown text to keep the app responsive. Formatting, links and images show as their Markdown source.`
}

/**
 * The editor's undo history budget. Lexical keeps every undo step as a full editor state. Each
 * state has its own map of every node in the note (about 48 bytes a node) and shares with the
 * next newer state every node the edit left alone; the nodes it does not share it keeps whole
 * (the node object and its text). So a one-paragraph edit of a 2 MB note costs about 1.9 MB
 * (the map), and a whole-note rewrite about 22 MB (measured: 16 such steps kept 257 MB, 2 kept 44 MB). The
 * history keeps the newest steps whose estimated bytes fit in 32 MB, at most 300 (maxUndoSteps) and always the
 * latest one, so Undo still works after a rewrite bigger than the budget.
 */
export const undoHistoryBudgetBytes = 32_000_000
const undoHistoryMapBytesPerNode = 48
const undoHistoryOwnNodeBytes = 400
export const maxUndoSteps = 300

/**
 * The estimated bytes one undo step retains: its node map over `nodeCount` nodes, plus the
 * `ownNodes` nodes (with `ownTextLength` characters of text) it does not share with the next
 * newer state.
 */
export function undoStepBytes(nodeCount: number, ownNodes: number, ownTextLength: number): number {
  return nodeCount * undoHistoryMapBytesPerNode + ownNodes * undoHistoryOwnNodeBytes + ownTextLength * 2
}

/**
 * How many of the oldest undo steps to drop so the rest fit the budget: `stepBytes` lists each
 * step's estimate, oldest first. The newest step is always kept.
 */
export function undoStepsToDrop(stepBytes: readonly number[]): number {
  let kept = 0
  let total = 0
  for (let index = stepBytes.length - 1; index >= 0; index -= 1) {
    total += stepBytes[index] ?? 0
    if (kept > 0 && (kept >= maxUndoSteps || total > undoHistoryBudgetBytes)) break
    kept += 1
  }
  return stepBytes.length - kept
}
