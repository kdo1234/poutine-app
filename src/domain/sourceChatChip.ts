import { extensionForMimeType } from './mediaTypes'
import type { SourceRecord } from './types'

/**
 * What a chat chip may do with one Source (plan 102). The decision is the source's type and
 * file name. A chip never invents text, and it never cuts text that extraction already stored.
 */
export const sourceTextNotReady = 'The text is not ready.'

export const sourceChipViewOnlyReason = 'Chat attaches PNG, JPEG, GIF, and WebP. This image stays on the source.'

export const sourceChipRefusedReason = 'Chat does not take old Office, video, audio, or zip.'

export type SourceChipSnapshot = {
  sourceId: string
  title: string
  prompt: string
  note: string
}

export type SourceChipUse =
  | { use: 'text' }
  | { use: 'image' }
  | { use: 'view-only'; reason: string }
  | { use: 'refused'; reason: string }

export type SourceChipSource = Pick<SourceRecord, 'mediaType'> & Partial<Pick<SourceRecord, 'originalFileName' | 'assetPath' | 'mimeType'>>

const chatImageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const viewOnlyExtensions = new Set(['heic', 'heif', 'tif', 'tiff', 'avif', 'bmp', 'svg'])
const refusedExtensions = new Set(['doc', 'xls', 'ppt', 'mp4', 'mov', 'mp3', 'wav', 'zip'])
const textMedia = new Set<SourceRecord['mediaType']>(['pdf', 'office', 'email', 'text', 'web'])

/** Attach from Vault asks the source module whether a pick is a source. */
export function referenceIsSource(kind: string): boolean {
  return kind === 'source'
}

function extensionOf(name: string | undefined): string {
  return /\.([a-z0-9]+)$/iu.exec(name ?? '')?.[1]?.toLowerCase() ?? ''
}

function mimeExtension(mime: string | undefined): string {
  const base = (mime ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return base ? extensionForMimeType(base) ?? '' : ''
}

/** Text sources become a text chip. Chat's image types stay image chips. The rest are named, not attached. */
export function sourceChipUse(record: SourceChipSource): SourceChipUse {
  const ext = extensionOf(record.originalFileName) || extensionOf(record.assetPath) || mimeExtension(record.mimeType)
  if (refusedExtensions.has(ext)) return { use: 'refused', reason: sourceChipRefusedReason }
  if (chatImageExtensions.has(ext)) return { use: 'image' }
  if (viewOnlyExtensions.has(ext) || record.mediaType === 'image') return { use: 'view-only', reason: sourceChipViewOnlyReason }
  if (textMedia.has(record.mediaType)) return { use: 'text' }
  return { use: 'refused', reason: sourceChipRefusedReason }
}

function presentText(value: string | undefined): string {
  return value && value.trim() ? value : ''
}

/**
 * The text a chip inserts. `fullText` is the sidecar when it was read (the whole extract).
 * A missing read leaves it undefined and the record's own text is used. Nothing here shortens it.
 */
export function sourceChipBody(input: {
  readableText?: string
  fullText?: string
  extractionStatus?: string
  extractionReason?: string
}): { body: string; note: string } {
  const stored = presentText(input.fullText) || presentText(input.readableText)
  const reason = presentText(input.extractionReason)
  const written = Boolean(input.extractionStatus) || Boolean(reason) || Boolean(stored)
  if (!written) return { body: sourceTextNotReady, note: sourceTextNotReady }
  if (!stored) return { body: reason, note: reason }
  return { body: stored, note: '' }
}

/** The prompt line. Newlines in the title stay on that line; the body is the stored text unchanged. */
export function sourceChipPromptText(title: string, body: string): string {
  return `Source “${title.replace(/[\r\n]+/gu, ' ')}”:\n${body}`
}

/** Frozen when the chip is attached. A later extraction does not change this value. */
export function sourceChipSnapshot(input: { sourceId: string; title: string; body: string; note: string }): SourceChipSnapshot {
  return {
    sourceId: input.sourceId,
    title: input.title,
    prompt: sourceChipPromptText(input.title, input.body),
    note: input.note,
  }
}

/** The Sources list's tag for a source a chat made (D1): "From chat ▸ <chat title>"; no title yet reads "From chat". */
export function sourceFromChatLabel(chatTitle: string | undefined): string {
  const title = chatTitle?.trim()
  return title ? `From chat ▸ ${title}` : 'From chat'
}

/** "Keep as Source" (D1): the source without its `chatId`, so deleting the chat no longer deletes it. */
export function sourceKeptFromChat<T extends { chatId?: string }>(source: T): Omit<T, 'chatId'> {
  const { chatId: _chatId, ...kept } = source
  void _chatId
  return kept
}
