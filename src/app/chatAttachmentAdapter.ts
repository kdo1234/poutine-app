import type { AttachmentAdapter, CompleteAttachment, PendingAttachment } from '@assistant-ui/react'
import { chatAttachmentLimitMessage, maxChatAttachments } from './chatAttachControls'
import { sanitizeSourceFileName } from '../domain/sourceFiles'
import { inspectIntakeFile } from '../domain/fileIntake'
import { chatAttachmentRefPart, type ChatAttachmentRef } from '../services/chatAttachmentRef'
import type { ChatSourceStore } from './orchestrators/chatSourceStore'

/** Where the adapter stores a sent file: the chat it belongs to and the vault store. */
export type ChatAttachmentSink = {
  chatId: () => Promise<string>
  store: ChatSourceStore['store']
}

/**
 * The chat composer's one attachment adapter (the owner of chat attachments). Every file a person picks, drops or pastes goes through
 * `inspectIntakeFile` first: size before any read (F3), extension plus magic bytes (F2), a
 * generated id and a timestamped name for a clipboard `image.png`, so a second paste never
 * replaces the first (F1). A refused file throws its reason, which the composer publishes as a
 * notice (SJ7; assistant-ui reports it as `composer.attachmentAddError`). `send` stores the file
 * as a source linked to the chat (`chatId`) and the message keeps only its id
 * ({@link chatAttachmentRefPart}); 
 */
export class ChatAttachmentAdapter implements AttachmentAdapter {
  /** Every file reaches `add`, so a refusal says why instead of assistant-ui's bare type list. */
  public accept = '*'

  /** Adds started and not yet in the composer, so a drop of twelve files counts all twelve. */
  private inFlight = 0

  /** `attachedCount`: how many attachments the composer already holds. */
  private readonly attachedCount: () => number

  /** Null where no vault is open (a test, a bare runtime): a send then refuses the file. */
  private readonly sink: ChatAttachmentSink | null

  public constructor(attachedCount: () => number = () => 0, sink: ChatAttachmentSink | null = null) {
    this.attachedCount = attachedCount
    this.sink = sink
  }

  public async add({ file }: { file: File }): Promise<PendingAttachment> {
    if (this.attachedCount() + this.inFlight >= maxChatAttachments) throw new Error(chatAttachmentLimitMessage)
    this.inFlight += 1
    const intake = await inspectIntakeFile(file, 'chat').finally(() => { this.inFlight -= 1 })
    if (!intake.ok) throw new Error(intake.message)
    return {
      id: intake.id,
      type: intake.mediaType.kind === 'image' ? 'image' : 'document',
      name: intake.name,
      contentType: intake.mediaType.mime,
      file,
      status: { type: 'requires-action', reason: 'composer-send' },
    }
  }

  public async send(attachment: PendingAttachment): Promise<CompleteAttachment> {
    return sendChatAttachment(this.sink, attachment)
  }

  public async remove() {
    // Nothing is stored before send; a sent attachment belongs to its chat (the chat delete, D5).
  }
}

/**
 * Stores one picked file as a source linked to its chat and returns the complete attachment that keeps only its id.
 * The composer's send runs it, and so does queuing a prompt whose attachments are not sent yet.
 */
export async function sendChatAttachment(sink: ChatAttachmentSink | null, attachment: PendingAttachment): Promise<CompleteAttachment> {
  if (!sink) throw new Error(`“${attachment.name}” can't be sent: no vault is open.`)
  const stored = await sink.store(attachment.file, sanitizeSourceFileName(attachment.name) || 'file', await sink.chatId())
  const ref: ChatAttachmentRef = { ...stored, kind: attachment.type === 'image' ? 'image' : 'document' }
  return { ...attachment, id: ref.sourceId, status: { type: 'complete' }, content: [chatAttachmentRefPart(ref)] }
}
