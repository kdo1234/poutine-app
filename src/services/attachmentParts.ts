import type { ChatMessage } from '../domain/types'
import { contentWithTextAttachments } from './aiCore'

/**
 * A message's text and native image parts for one wire format (attachments slice B). Every
 * catalog wire format (OpenAI, Ollama, and their tool channel, F4) takes its parts from here, so
 * a model that sees images gets the pixels on every path, not only on the plain chat one. The
 * images are the data URLs the resolver (src/app/chatAttachmentResolver.ts) filled for a model
 * that takes images; a text-only model's attachments are already text.
 */
export type AttachmentParts = { text: string; images: string[] }

export function attachmentParts(message: ChatMessage): AttachmentParts {
  const images = message.role === 'user' ? (message.attachments ?? []).flatMap((attachment) => (attachment.image ? [attachment.image] : [])) : []
  return { text: contentWithTextAttachments(message), images }
}

/** The base64 payload of a data URL (Ollama's `images` take it bare). */
export function base64OfDataUrl(value: string): string {
  return value.replace(/^data:[^,]+,/u, '')
}
