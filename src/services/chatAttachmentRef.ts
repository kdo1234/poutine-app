import type { CompleteAttachment, ThreadUserMessagePart } from '@assistant-ui/react'
import type { SourceChipSnapshot } from '../domain/sourceChatChip'

/**
 * A chat attachment is stored by id only (F6): the file is a source in the vault
 * (`assets/<id>/<fileName>`, the source's `chatId` names the chat), and the chat's messages and queued prompts hold one `data` part naming it. No image
 * data URL or file bytes are written to `chat/*.jsonl`. A part of any other shape is dropped
 * on read and on write (no reader for the older inline format).
 * A source chip is the exception: its `poutine-source-chip` part keeps the text the message
 * was attached with. A later extraction updates the Source, not that message.
 */
export type ChatAttachmentRef = {
  sourceId: string
  fileName: string
  mimeType: string
  byteSize: number
  kind: 'image' | 'document'
}

/** The `name` of the one `data` part a stored chat file holds. */
const chatAttachmentRefPartName = 'poutine-source'

/** The `name` of the data part that keeps a source chip's text. */
const sourceChipPartName = 'poutine-source-chip'

export function chatAttachmentRefPart(ref: ChatAttachmentRef): ThreadUserMessagePart {
  return { type: 'data', name: chatAttachmentRefPartName, data: ref }
}

function isRef(value: unknown): value is ChatAttachmentRef {
  if (!value || typeof value !== 'object') return false
  const ref = value as Record<string, unknown>
  return typeof ref.sourceId === 'string' && typeof ref.fileName === 'string' && typeof ref.mimeType === 'string'
    && typeof ref.byteSize === 'number' && (ref.kind === 'image' || ref.kind === 'document')
}

export function sourceChipPart(chip: SourceChipSnapshot): ThreadUserMessagePart {
  return { type: 'data', name: sourceChipPartName, data: chip }
}

function isSourceChip(value: unknown): value is SourceChipSnapshot {
  if (!value || typeof value !== 'object') return false
  const chip = value as Record<string, unknown>
  return typeof chip.sourceId === 'string' && typeof chip.title === 'string' && typeof chip.prompt === 'string' && typeof chip.note === 'string'
}

/** The source chip an attachment's content names, or null. */
export function sourceChipOf(attachment: { content?: readonly ThreadUserMessagePart[] }): SourceChipSnapshot | null {
  for (const part of attachment.content ?? []) {
    if (part.type === 'data' && part.name === sourceChipPartName && isSourceChip(part.data)) {
      const { sourceId, title, prompt, note } = part.data
      return { sourceId, title, prompt, note }
    }
  }
  return null
}

/** The source an attachment's content names, or null. */
export function chatAttachmentRefOf(attachment: { content?: readonly ThreadUserMessagePart[] }): ChatAttachmentRef | null {
  for (const part of attachment.content ?? []) {
    if (part.type === 'data' && part.name === chatAttachmentRefPartName && isRef(part.data)) {
      const { sourceId, fileName, mimeType, byteSize, kind } = part.data
      return { sourceId, fileName, mimeType, byteSize, kind }
    }
  }
  return null
}

type StorableAttachment = Pick<CompleteAttachment, 'id' | 'type' | 'name' | 'contentType'> & { content?: readonly ThreadUserMessagePart[] }

/** The stored form of a chat attachment: its id, name and type, its reference part, and a source chip when it has one. */
export function idOnlyChatAttachment(attachment: StorableAttachment): CompleteAttachment {
  const ref = chatAttachmentRefOf(attachment)
  const chip = sourceChipOf(attachment)
  return {
    id: attachment.id,
    type: attachment.type,
    name: attachment.name,
    ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
    status: { type: 'complete' },
    content: [
      ...(ref ? [chatAttachmentRefPart(ref)] : []),
      ...(chip ? [sourceChipPart(chip)] : []),
    ],
  }
}

/** The attachment naming another source: its id and its reference part move together, so a copied chat reads its own copy. */
export function chatAttachmentWithSourceId<T extends StorableAttachment>(attachment: T, sourceId: string): T {
  const ref = chatAttachmentRefOf(attachment)
  return {
    ...attachment,
    id: sourceId,
    ...(ref && attachment.content
      ? { content: attachment.content.map((part) => (part.type === 'data' && part.name === chatAttachmentRefPartName ? chatAttachmentRefPart({ ...ref, sourceId }) : part)) }
      : {}),
  }
}
