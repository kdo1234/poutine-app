import { boundedCache, type BoundedCache } from '../domain/boundedCache'
import { sha256Hex } from '../domain/sources'
import type { ChatAttachment, ChatMessage } from '../domain/types'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { bytesToBase64 } from '../platform/base64Bytes'
import { readIntakeBytes } from '../domain/fileIntake'
import { joinPageTexts, sourcePageMimeType } from '../domain/sourcePages'
import { maxChatAttachments } from './chatAttachControls'
import { logRuntimeError } from '../services/logger'
import { modelImageInput, type ModelImageInput } from '../services/modelImageInput'

/**
 * Fills a request's attachments from the vault: the chat holds only the
 * sources' ids, so each request reads the files back and shapes them for the model's input
 * (`capabilities.input`). An image goes as an image part to a model that sees images, and as
 * the text Apple Vision reads from it to one that doesn't (D11, no OCR text beside a native
 * image, so tokens are not doubled). A document goes as its text. A file gone from the vault is
 * named as missing, never dropped silently. A coding agent gets nothing here: it reads them
 * through `read_source` (and `list_message_sources`).
 */
export type ChatAttachmentResolverDeps = {
  read: (attachment: Pick<ChatAttachment, 'sourceId' | 'fileName'>) => Promise<Uint8Array | null>
  /** The text already extracted from a source (PDF, email, Office, text), or null while there is none. An image keeps its Vision text (Q4). */
  readText?: (sourceId: string) => Promise<string | null>
  /**
   * The pages of an image source, in page order, or null for a source that has none (a plain file). A page
   * reads its stored text (`<pageId>.md`, null while there is none) and its image on demand.
   */
  readPages?: (sourceId: string) => Promise<ChatAttachmentPage[] | null>
  /** Asked once per request, and only when a message has attachments. */
  imageInput: () => Promise<ModelImageInput>
  /** Apple Vision text recognition (Mac helper, iOS plugin); undefined where the device has none. */
  recognizeText?: (bytes: Uint8Array, mimeType: string) => Promise<string>
  /** Recognized text per attachment, kept for the session so a later turn does not run Vision again. */
  recognized?: RecognizedTextCache
}

/** One page of an image source as the request reads it. */
export type ChatAttachmentPage = {
  id: string
  readText: () => Promise<string | null>
  readImage: () => Promise<Uint8Array | null>
}

/** Recognized text keyed by attachment id; the entry holds the file's SHA-256 digest (not its bytes), so a changed file is read again. */
export type RecognizedTextCache = BoundedCache<string, { digest: string; text: string }>

const recognizedCacheLimit = 200

export function createRecognizedTextCache(): RecognizedTextCache {
  return boundedCache(recognizedCacheLimit)
}

/** The text-only reader the attachment code wants, from the platform's page recognizer (`.text`); undefined where the device has none. */
export function pageTextReader(recognizePage: ((bytes: Uint8Array) => Promise<{ text: string }>) | undefined): ((bytes: Uint8Array, mimeType: string) => Promise<string>) | undefined {
  return recognizePage && (async (bytes) => (await recognizePage(bytes)).text)
}

/** The one cache of the session: the check before a send and the request that follows read the picture once between them. */
export const sessionRecognizedText = createRecognizedTextCache()

async function recognizedText(key: string, bytes: Uint8Array, mime: string, recognize: (bytes: Uint8Array, mimeType: string) => Promise<string>, cache?: RecognizedTextCache) {
  const digest = cache ? await sha256Hex(bytes) : ''
  const hit = cache?.get(key)
  if (hit && hit.digest === digest) return hit.text
  let failed = false
  const text = (await recognize(bytes, mime).catch(() => { failed = true; return '' })).trim()
  if (cache && !failed) {
    cache.set(key, { digest, text })
  }
  return text
}

function quotedName(name: string) {
  return name.replace(/["<>]/gu, '_')
}

type Resolving = Omit<ChatAttachmentResolverDeps, 'imageInput'> & { imageInput: ModelImageInput }

async function resolvedImage(attachment: ChatAttachment, bytes: Uint8Array, deps: Resolving): Promise<ChatAttachment> {
  const mime = attachment.contentType ?? 'image/png'
  if (deps.imageInput.image === 'native') return { ...attachment, image: `data:${mime};base64,${bytesToBase64(bytes)}` }
  if (!deps.recognizeText) return { ...attachment, text: `[Image “${attachment.name}”: this model can't see images, and text recognition is unavailable on this device]` }
  const text = await recognizedText(attachment.sourceId, bytes, mime, deps.recognizeText, deps.recognized)
  return {
    ...attachment,
    text: text
      ? `<attachment name="${quotedName(attachment.name)}" kind="image" ocr="apple-vision">\n${text}\n</attachment>`
      : `[Image “${attachment.name}”: no readable text; this model can't see images]`,
  }
}

/** The images one message may still send as images: its pages count against `maxChatAttachments`. */
type ImageBudget = { left: number }

/** A page's text: the stored text, else Vision on its image (only then), else ''. */
async function pageText(sourceId: string, page: ChatAttachmentPage, deps: Resolving): Promise<string> {
  const stored = (await page.readText())?.trim()
  if (stored) return stored
  if (!deps.recognizeText) return ''
  const bytes = await page.readImage()
  return bytes ? recognizedText(`${sourceId}:${page.id}`, bytes, sourcePageMimeType, deps.recognizeText, deps.recognized) : ''
}

function pageName(attachment: ChatAttachment, index: number, count: number) {
  return count > 1 ? `${attachment.name} (page ${index + 1})` : attachment.name
}

/** An image source with pages: a vision model gets each page image (up to the budget, the rest as text with a note), any other model the page text. */
async function resolvedPages(attachment: ChatAttachment, pages: readonly ChatAttachmentPage[], deps: Resolving, budget: ImageBudget): Promise<ChatAttachment[]> {
  const out: ChatAttachment[] = []
  let textFrom = 0
  if (deps.imageInput.image === 'native') {
    for (const [index, page] of pages.entries()) {
      if (budget.left <= 0) break
      const bytes = await page.readImage()
      if (!bytes) break
      budget.left -= 1
      textFrom = index + 1
      out.push({ ...attachment, name: pageName(attachment, index, pages.length), image: `data:${sourcePageMimeType};base64,${bytesToBase64(bytes)}`, contentType: sourcePageMimeType })
    }
    if (textFrom >= pages.length) return out
  }
  const rest = pages.slice(textFrom)
  const texts = await Promise.all(rest.map((page) => pageText(attachment.sourceId, page, deps)))
  const body = textFrom > 0
    ? texts.flatMap((text, index) => (text ? [`## Page ${textFrom + index + 1}\n\n${text}`] : [])).join('\n\n')
    : joinPageTexts(texts)
  if (textFrom > 0) {
    const note = `[Pages ${textFrom + 1}-${pages.length} of “${attachment.name}” are sent as text: a message takes at most ${maxChatAttachments} images.]`
    out.push({ ...attachment, text: `${note}\n<attachment name="${quotedName(attachment.name)}" kind="image">\n${body}\n</attachment>` })
    return out
  }
  if (body) return [{ ...attachment, text: `<attachment name="${quotedName(attachment.name)}" kind="image">\n${body}\n</attachment>` }]
  if (!deps.recognizeText && texts.every((text) => !text)) return [{ ...attachment, text: `[Image “${attachment.name}”: this model can't see images, and text recognition is unavailable on this device]` }]
  return [{ ...attachment, text: `[Image “${attachment.name}”: no readable text; this model can't see images]` }]
}

async function resolvedAttachment(attachment: ChatAttachment, deps: Resolving, budget: ImageBudget): Promise<ChatAttachment[]> {
  if (attachment.sourceChip) return [{ ...attachment, text: attachment.sourceChip.prompt }]
  const wrapped = (text: string) => ({ ...attachment, text: `<attachment name="${quotedName(attachment.name)}">\n${text}\n</attachment>` })
  if (attachment.type !== 'image') {
    // A source with extracted text sends that text, not a re-read of the file.
    const extracted = await deps.readText?.(attachment.sourceId)
    if (extracted) return [wrapped(extracted)]
  } else {
    const pages = await deps.readPages?.(attachment.sourceId)
    if (pages?.length) return resolvedPages(attachment, pages, deps, budget)
  }
  const bytes = await deps.read(attachment)
  if (!bytes) return [{ ...attachment, text: `[Attachment “${attachment.name}” is missing from the vault]` }]
  if (attachment.type === 'image') {
    budget.left -= 1
    return [await resolvedImage(attachment, bytes, deps)]
  }
  return [wrapped(new TextDecoder().decode(bytes))]
}

export async function resolveChatAttachments(messages: readonly ChatMessage[], deps: ChatAttachmentResolverDeps): Promise<ChatMessage[]> {
  if (!messages.some((message) => message.attachments?.length)) return [...messages]
  const imageInput = await deps.imageInput()
  if (imageInput.image === 'tool') return [...messages]
  const resolving: Resolving = { ...deps, imageInput }
  return Promise.all(messages.map(async (message) => {
    if (!message.attachments?.length) return message
    const budget: ImageBudget = { left: maxChatAttachments }
    const resolved: ChatAttachment[] = []
    // In order, so the budget runs down the way the person attached them.
    for (const attachment of message.attachments) resolved.push(...await resolvedAttachment(attachment, resolving, budget))
    return { ...message, attachments: resolved }
  }))
}

/**
 * D11, before the message enters the thread: the composer's images that a model which cannot see
 * images would get as an empty read (no text found). Uses the session cache, so the request that
 * follows does not run Vision again. Empty when the model sees images or this device cannot read text.
 */
export async function composerImagesWithoutText(
  attachments: readonly { id: string; name: string; type: string; file?: File }[],
  model: Parameters<typeof modelImageInput>[0] | undefined,
  recognizeText: ((bytes: Uint8Array, mimeType: string) => Promise<string>) | undefined,
): Promise<Pick<ChatAttachment, 'sourceId' | 'name'>[]> {
  const images = attachments.filter((attachment) => attachment.type === 'image' && attachment.file)
  if (!model || !recognizeText || images.length === 0) return []
  try {
    return await emptyTextImages(images, model, recognizeText)
  } catch (error) {
    // Not being able to tell (a failed capability or file read) is not a reason to hold the send (READ-2): the request reports it.
    logRuntimeError('chat.empty_ocr_check_failed', error)
    return []
  }
}

async function emptyTextImages(
  images: readonly { id: string; name: string; file?: File }[],
  model: Parameters<typeof modelImageInput>[0],
  recognizeText: (bytes: Uint8Array, mimeType: string) => Promise<string>,
): Promise<Pick<ChatAttachment, 'sourceId' | 'name'>[]> {
  if ((await modelImageInput(model)).image !== 'text') return []
  const empty: Pick<ChatAttachment, 'sourceId' | 'name'>[] = []
  for (const image of images) {
    const file = image.file as File
    const intake = await readIntakeBytes(file, 'chat')
    if (!intake.ok) continue
    const bytes = intake.bytes
    const text = await recognizedText(image.id, bytes, file.type || 'image/png', recognizeText, sessionRecognizedText)
    if (!text) empty.push({ sourceId: image.id, name: image.name })
  }
  return empty
}

/** D11: asks whether to send images no text could be read from. False cancels the send. */
export function confirmEmptyImageText(images: readonly Pick<ChatAttachment, 'name'>[]): Promise<boolean> {
  const names = images.map((image) => `“${image.name}”`).join(', ')
  return confirmDestructiveAction({
    title: 'No readable text in the image',
    message: `This model can't see images and no text could be read from ${names}. It would get only a note that the image has no readable text. Send anyway?`,
    confirmTitle: 'Send Anyway',
    cancelTitle: 'Cancel',
  })
}
