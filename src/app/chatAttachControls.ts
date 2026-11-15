import type { ActionMenuEntry } from '../components/ActionMenu'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { chatContextIdKeyForKind, type VaultChatContext } from '../services/chatVault'
import { sourcePageMimeType, sourceShownFilePath, sourcePagesOf } from '../domain/sourcePages'
import { sourceDisplayTitle } from '../domain/sources'
import type { ObjectKind, SourceRecord } from '../domain/types'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { chatAttachmentRefPart } from '../services/chatAttachmentRef'
import type { ThreadUserMessagePart } from '@assistant-ui/react'

/** The most files one message carries (design §5, D2); the eleventh is refused as a red chip. */
export const maxChatAttachments = 10

export const chatAttachmentLimitMessage = `A message takes at most ${maxChatAttachments} attachments. Remove one to attach another.`

/** The most red "refused" chips a composer keeps; a drop of fifty bad files shows the last few. */
export const maxRejectedAttachmentChips = 6

export type RejectedAttachmentChip = { id: string; reason: string }

/**
 * The composer's red chips for files `ChatAttachmentAdapter` refused (design §4): the reason
 * stays on screen until dismissed, and a second refusal with the same words is one chip.
 */
export function withRejectedChip(chips: readonly RejectedAttachmentChip[], reason: string): RejectedAttachmentChip[] {
  if (chips.some((chip) => chip.reason === reason)) return [...chips]
  return [...chips, { id: `rejected:${chips.length}:${reason}`, reason }].slice(-maxRejectedAttachmentChips)
}

export function withoutRejectedChip(chips: readonly RejectedAttachmentChip[], id: string): RejectedAttachmentChip[] {
  return chips.filter((chip) => chip.id !== id)
}

export type ChatAttachHandlers = {
  files: () => void
  photo: () => void
  /** Take Photo…: the camera, one source with every page. Absent where the platform has no camera. */
  takePhoto?: () => void
  vault: () => void
  removeAll: () => void
}

/** The desktop paperclip menu (design §3): files, photos, Take Photo… where there is a camera, a vault file, then Remove All. */
export function chatAttachMenuEntries(attachmentCount: number, filesShortcut: string | undefined, handlers: ChatAttachHandlers): ActionMenuEntry[] {
  return [
    { id: 'chat-attach-files', label: 'Attach Files…', group: 'add', ...(filesShortcut ? { shortcut: filesShortcut } : {}), onSelect: handlers.files },
    { id: 'chat-attach-photo', label: 'Attach Photo…', group: 'add', onSelect: handlers.photo },
    ...(handlers.takePhoto ? [{ id: 'chat-attach-take-photo', label: 'Take Photo…', group: 'add', onSelect: handlers.takePhoto }] : []),
    { id: 'chat-attach-vault', label: 'Attach from Vault…', group: 'add', onSelect: handlers.vault },
    {
      id: 'chat-attach-remove-all',
      label: 'Remove All',
      group: 'remove',
      ...(attachmentCount === 0 ? { disabledReason: 'Nothing is attached' } : {}),
      onSelect: handlers.removeAll,
    },
  ]
}

/** Whether a drag carries files, so the drop overlay shows for a file drag and not for dragged text. */
export function dragCarriesFiles(types: readonly string[] | DOMStringList | undefined): boolean {
  return Array.from(types ?? []).includes('Files')
}

/** A paste over this many characters is offered as a text attachment (design D9); never automatic. */
export const longPasteOfferChars = 20000

export type LongPasteOffer = { text: string }

/** The offer for a paste of `text`, or null when it is short. */
export function longPasteOffer(text: string): LongPasteOffer | null {
  return text.length > longPasteOfferChars ? { text } : null
}

/** The pasted text as the file the offer attaches. */
export function longPasteFile(offer: LongPasteOffer): File {
  return new File([offer.text], 'Pasted text.txt', { type: 'text/plain' })
}

/** The composer's text once the offer is taken: the pasted run leaves it, the rest stays. */
export function textWithoutPaste(composerText: string, offer: LongPasteOffer): string {
  return composerText.includes(offer.text) ? composerText.replace(offer.text, '') : composerText
}

/** The chat's context with a vault note or source added as an object reference (no file copy). */
export function chatContextWithReference(context: VaultChatContext | undefined, reference: ResolvedObjectReference): VaultChatContext {
  const kind = reference.kind as ObjectKind
  const idKey = chatContextIdKeyForKind(kind)
  return idKey ? { ...context, [idKey]: reference.id } : { ...context, objectKind: kind, objectId: reference.id }
}

/** What the composer exposes to attach a source: the ids it already holds and a way to add one complete attachment. */
export type ComposerSourceTarget = {
  attachedIds: readonly string[]
  add: (attachment: { id: string; type: 'image'; name: string; contentType: string; content: ThreadUserMessagePart[] }) => void
}

/**
 * Attaches an EXISTING image source to the composer by id, with all its pages and no copy: one chip
 * per source. The chat request reads the pages back (`resolveChatAttachments`). The vault picker and
 * the camera capture both call it. Returns the refusal reason, or null when the chip was added.
 */
export function attachSourceToComposer(target: ComposerSourceTarget, source: SourceRecord): string | null {
  if (source.mediaType !== 'image' || sourcePagesOf(source).length === 0) return `“${sourceDisplayTitle(source)}” has no pages to attach.`
  if (target.attachedIds.includes(source.id)) return `“${sourceDisplayTitle(source)}” is already attached.`
  if (target.attachedIds.length >= maxChatAttachments) return chatAttachmentLimitMessage
  target.add({
    id: source.id,
    type: 'image',
    name: sourceDisplayTitle(source),
    contentType: sourcePageMimeType,
    content: [chatAttachmentRefPart({
      sourceId: source.id,
      fileName: pathBaseName(sourceShownFilePath(source)),
      mimeType: sourcePageMimeType,
      byteSize: source.byteSize ?? 0,
      kind: 'image',
    })],
  })
  return null
}
