import { deepEqual } from '../domain/deepEqual'
import { codingAgentRunsFrom, type CodingAgentRuns } from '../domain/codingAgentModels'
import type { ThreadHistoryAdapter, ThreadMessage } from '@assistant-ui/react'
import { archiveMutation } from '../domain/archiveMutation'
import { stripBidiControls } from '../domain/visibleText'
import { createChatId, isPoutineId } from '../domain/ids'
import { generatedChatContextExcerptKeys } from '../domain/poutineRules'
import { isObjectKind } from '../domain/objectKindConfig'
import { isProviderKind } from '../domain/harnessRegistry'
import { chatIdFromPath, chatMetadataPath, isChatMetadataFilePath, chatMessagesPathForId } from '../domain/objectStorage'
import type { ModelConfig, ObjectKind } from '../domain/types'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { chatAttachmentWithSourceId, idOnlyChatAttachment } from './chatAttachmentRef'
import { localCompactDateTime } from '../domain/localTimestamps'
import { contentRevision } from '../domain/contentRevision'
import { readVaultTextIfPresent, unreadableFileError } from './vaultFileRead'
import { updateVaultTextFile, writeVaultTextIfUnchanged } from './vaultTextFileWrite'
import { logRuntimeError, poutineRuntimeLogger } from './logger'
import { compareCodePoints } from '../domain/compareCodePoints'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { decodeJson, decodeJsonOrThrow, isRecordAs } from '../domain/jsonDecode'
import { untitledChatTitle } from '../domain/chatSearch'
import { markdownTextLines } from '../domain/markdownLineEndings'
import { objectReferenceIdsInMarkdown } from '../domain/objectReferenceLinks'
import { serialByKey } from '../domain/keyedSerial'
import { uniqueSorted } from '../domain/uniqueSorted'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { boundedCache } from '../domain/boundedCache'
import { nowDate } from '../domain/dateKeys'

export type StoredMessageRepository = Awaited<ReturnType<ThreadHistoryAdapter['load']>>
export type StoredMessageRepositoryItem = Parameters<ThreadHistoryAdapter['append']>[0]

const chatWriteLocks = serialByKey()

export type VaultChatMetadata = {
  remoteId: string
  externalId?: string
  title?: string
  archived?: boolean
  pinned?: boolean
  createdAt?: string
  updatedAt?: string
  messageCount?: number
  sentMessageCount?: number
  receivedMessageCount?: number
  path?: string
  /** The device that started the chat: only it writes the chat. */
  startedOnDeviceId?: string
  startedOnDeviceName?: string
  /** The chat's message text for search: filled only by the index reader, from the .jsonl. */
  messageText?: string
  /** The attachment ids the chat holds (its messages, queued prompts and context): the read
   *  model indexes them as the chat's references, so a chat delete sees another chat's use (D5). */
  sourceIds?: string[]
  context?: VaultChatContext
  projectId?: string
}

export const chatListChangedEvent = 'poutine:chat-list-changed'

export type ChatListChangedDetail = {
  remoteId?: string
  action?: 'upsert' | 'delete'
  path?: string
}

export function chatListChangedDetail(event: Event): ChatListChangedDetail {
  return (event as CustomEvent<ChatListChangedDetail>).detail ?? {}
}

function notifyChatListChanged(detail: ChatListChangedDetail = {}) {
  if (typeof window === 'undefined') return
  dispatchTypedEvent(chatListChangedEvent, window, { detail })
}

type ChatFileRollbackApi = Pick<NonNullable<ReturnType<typeof platformApi>>, 'readFile' | 'writeFile' | 'deleteFile'>

async function rollbackAppendedChatFile(api: ChatFileRollbackApi, path: string, appendedContent: string) {
  if (!api.readFile) return
  let current: string
  try {
    current = await api.readFile(path)
  } catch (error) {
    logRuntimeError('chat.rollback_read_failed', error)
    return
  }
  if (!current.endsWith(appendedContent)) return
  const previous = current.slice(0, -appendedContent.length)
  if (previous) {
    // Only over the text read here: a write landing in between is kept (Z7).
    await writeVaultTextIfUnchanged(path, previous, contentRevision(current)).catch((error) => logRuntimeError('chat.rollback_failed', error))
  } else {
    await api.deleteFile?.(path).catch((error) => logRuntimeError('chat.rollback_failed', error))
  }
}

export type VaultChatContext = {
  personId?: string
  projectId?: string
  taskId?: string
  noteId?: string
  noteExcerpt?: string
  transcriptId?: string
  paperId?: string
  sourceId?: string
  chatId?: string
  date?: string
  /**
   * Any object kind without a dedicated `<kind>Id` slot above (report, team,
   * card, …) is carried here, so "Chat about this" never loses the object or
   * mis-files its id as a chat id.
   */
  objectKind?: ObjectKind
  objectId?: string
  mode?: 'chat' | 'extract_tasks'
  model?: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>
  /** The coding agents' model and thinking level for this chat, one entry per agent (src/domain/codingAgentModels.ts). */
  agentRuns?: CodingAgentRuns
}

/** Object kinds with a dedicated `${kind}Id` slot in the chat context (the `${kind}Id` convention). */
export const chatContextDedicatedIdKeys = ['personId', 'projectId', 'taskId', 'noteId', 'transcriptId', 'paperId', 'sourceId', 'chatId'] as const satisfies readonly (keyof VaultChatContext)[]

type ChatContextDedicatedIdKey = typeof chatContextDedicatedIdKeys[number]

export function chatContextIdKeyForKind(kind: ObjectKind | 'chat'): ChatContextDedicatedIdKey | undefined {
  const key = `${kind}Id`
  return (chatContextDedicatedIdKeys as readonly string[]).includes(key) ? key as ChatContextDedicatedIdKey : undefined
}

/** The chat-context excerpt fields (`VaultChatContext`); a descriptor's `chatContextExcerptKey` must name one. */
const chatContextExcerptKeys = ['noteExcerpt'] as const satisfies readonly (keyof VaultChatContext)[]

type ChatContextExcerptKey = typeof chatContextExcerptKeys[number]

/** The context field a selection excerpt of `kind`'s object goes in, from its descriptor (KIND-2). */
export function chatContextExcerptKeyForKind(kind: ObjectKind | 'chat'): ChatContextExcerptKey | undefined {
  const key = kind === 'chat' ? undefined : generatedChatContextExcerptKeys[kind]
  return (chatContextExcerptKeys as readonly string[]).includes(key ?? '') ? key as ChatContextExcerptKey : undefined
}

export function chatContextForObject(
  kind: ObjectKind | 'chat' | 'day',
  id: string,
  model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>,
  contextText = '',
): VaultChatContext {
  if (kind === 'day') return { date: id, model }
  const idKey = chatContextIdKeyForKind(kind)
  const excerptKey = chatContextExcerptKeyForKind(kind)
  const excerpt = excerptKey && contextText.trim() ? { [excerptKey]: contextText.trim() } : {}
  if (idKey) return { [idKey]: id, ...excerpt, model }
  return { objectKind: kind as ObjectKind, objectId: id, model }
}

type VaultChatAttachment = NonNullable<ThreadMessage['attachments']>[number]

export type VaultChatQueuedPrompt = {
  id: string
  text: string
  attachments?: readonly VaultChatAttachment[]
  context?: VaultChatContext
  /** The app model current when the prompt was queued, kept apart from `context` so restoring the
   * prompt never pins it into the chat; it runs the prompt only when `context` pins no model. */
  model?: VaultChatContext['model']
  createdAt: string
}

/** The model fields a chat context holds, from a model config. */
export function chatContextModel(model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>): NonNullable<VaultChatContext['model']> {
  return {
    provider: model.provider,
    model: model.model,
    ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
  }
}

/**
 * What a prompt queued now keeps: the chat's context and, when the chat pins no model, the model
 * current at queue time, so the prompt runs on the model the user saw when queueing it, not on
 * whatever the app model is when it is sent.
 */
export function queuedPromptContext(
  context: VaultChatContext | undefined,
  model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'> | undefined,
): Pick<VaultChatQueuedPrompt, 'context' | 'model'> {
  return {
    ...(context ? { context } : {}),
    ...(!context?.model && model?.provider && model.model ? { model: chatContextModel(model) } : {}),
  }
}

/** The message-metadata key a queued prompt's own context and model ride under to the adapter. */
export const queuedPromptContextMetadataKey = 'queuedChatContext'

/** The context a queued prompt is sent with: its own, with its queue-time model when it pins none. */
export function queuedPromptSendContext(prompt: Pick<VaultChatQueuedPrompt, 'context' | 'model'>): VaultChatContext | undefined {
  if (!prompt.model || prompt.context?.model) return prompt.context
  return { ...prompt.context, model: prompt.model }
}

export type VaultChatQueue = {
  dequeueEnabled: boolean
  items: VaultChatQueuedPrompt[]
  contextWindow?: {
    key: string
    contextFull: boolean
    message?: string
    metadata?: Record<string, unknown>
    updatedAt: string
  }
}

export type VaultChatMessage = {
  id: string
  role: ThreadMessage['role']
  content: ThreadMessage['content']
  createdAt: string
  parent_message_id?: string | null
  attachments?: ThreadMessage['attachments']
  input_tokens?: number
  output_tokens?: number
  cached_tokens?: number
  model_response?: unknown
  feedback?: 'positive' | 'negative'
  metadata?: ThreadMessage['metadata']
  status: ThreadMessage['status']
  run_settings?: StoredMessageRepositoryItem['runConfig']
}

export type VaultChatFile = {
  format: 'poutine.chat.v1'
  id: string
  title: string
  manualTitle?: boolean
  archived?: boolean
  pinned?: boolean
  createdAt: string
  updatedAt: string
  messageCount?: number
  sentMessageCount?: number
  receivedMessageCount?: number
  startedOnDeviceId?: string
  startedOnDeviceName?: string
  /** Set on a chat made by Continue on this device: where it was copied from. Not indexed, so it is no link. */
  continuedFromChatId?: string
  /** The attachment ids the chat's messages hold (a summary: the messages live in the .jsonl). */
  sourceIds?: string[]
  currentMessageId?: string | null
  context?: VaultChatContext
  queue?: VaultChatQueue
  messages: VaultChatMessage[]
}

/** The device identity every new chat records, set at boot (C8b-1). Null until then: writes refuse (READ-2). */
let chatDevice: { id: string; name: string } | null = null
export function setChatDeviceIdentity(identity: { id: string; name: string } | null) { chatDevice = identity }

/** A chat is written only by the device that started it. */
export class ChatLockedError extends Error {
  readonly deviceName: string
  constructor(deviceName: string) {
    super(`This chat was started on ${deviceName}, so it's read-only here.`)
    this.name = 'ChatLockedError'
    this.deviceName = deviceName
  }
}

/** Null when this device may write the chat. A chat with no device is foreign: no special branch (every chat records its device). */
export function chatLockReason(chat: Pick<VaultChatFile, 'startedOnDeviceId' | 'startedOnDeviceName'>): string | null {
  if (chatDevice && chat.startedOnDeviceId === chatDevice.id) return null
  return chat.startedOnDeviceName || 'another device'
}

function newVaultChatFile(id: string, title: string, now: string): VaultChatFile {
  if (!chatDevice) throw new Error('Unable to start a chat: this device has no identity yet.')
  return {
    format: 'poutine.chat.v1',
    id,
    title,
    createdAt: now,
    updatedAt: now,
    startedOnDeviceId: chatDevice.id,
    startedOnDeviceName: chatDevice.name,
    messages: [],
  }
}

export function chatFilePath(root: string, remoteId: string) {
  if (!isPoutineId(remoteId, 'chat')) throw new Error(`Invalid chat id: ${remoteId}`)
  return joinVaultPath(root, chatMetadataPath(remoteId))
}

/** Inverse of {@link chatFilePath}: maps a canonical chat metadata or messages file path
 *  (`chat/chat_YYMMDD_HHMMSS.json|.jsonl`) back to its chat id, or null when the path is not
 *  a canonical chat file. */
export function chatRemoteIdFromPath(path: string): string | null {
  return chatIdFromPath(path)
}

export function chatMessagesPath(jsonPath: string) {
  return jsonPath.replace(/\.json$/, '.jsonl')
}

export function chatMessagesFilePath(root: string, remoteId: string) {
  if (!isPoutineId(remoteId, 'chat')) throw new Error(`Invalid chat id: ${remoteId}`)
  return joinVaultPath(root, chatMessagesPathForId(remoteId))
}

/** One messages-file line (`lineNumber` is 1-based, for the error); throws when it is not a valid message. */
export function parseVaultMessageLine(line: string, lineNumber: number): VaultChatMessage {
  const decoded = decodeJson(line, isRecordAs<VaultChatMessage>)
  if (!decoded.ok) throw decoded.reason === 'invalid-json' ? new SyntaxError(`Invalid chat message JSON on line ${lineNumber}.`) : new Error(`Invalid chat message on line ${lineNumber}.`)
  const msg = decoded.value
  if (!isNonEmptyString(msg.id)) throw new Error(`Invalid chat message id on line ${lineNumber}: ${invalidValueLabel(msg.id)}`)
  if (!Array.isArray(msg.content)) throw new Error(`Invalid chat message content on line ${lineNumber}.`)
  if (!msg.status) throw new Error(`Missing chat message status on line ${lineNumber}: ${msg.id}`)
  if (msg.parent_message_id !== undefined && msg.parent_message_id !== null && !isNonEmptyString(msg.parent_message_id)) {
    throw new Error(`Invalid chat parent message id on line ${lineNumber}: ${invalidValueLabel(msg.parent_message_id)}`)
  }
  return msg
}

/** Every message of a messages file; a malformed line throws (a rewrite must never drop it, STORE-4). */
export function parseVaultMessages(raw: string): VaultChatMessage[] {
  const messages: VaultChatMessage[] = []
  const indexById = new Map<string, number>()
  const lines = markdownTextLines(raw)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    if (!trimmed) continue
    const msg = parseVaultMessageLine(trimmed, index + 1)
    const existing = indexById.get(msg.id)
    if (existing !== undefined) {
      messages[existing] = msg
    } else {
      indexById.set(msg.id, messages.length)
      messages.push(msg)
    }
  }
  return messages
}

/** A messages file read for a rewrite: its messages, and the lines that are not messages (a cut-off tail, a hand edit) with their positions among the non-empty lines, so the rewrite keeps them (STORE-4) instead of failing every later save of the chat. */
export function parseVaultMessagesKeepingUnreadable(raw: string): { messages: VaultChatMessage[]; unreadable: Array<{ index: number; line: string }> } {
  const readable: string[] = []
  const unreadable: Array<{ index: number; line: string }> = []
  markdownTextLines(raw).filter((line) => line.trim() !== '').forEach((line, index) => {
    try {
      parseVaultMessageLine(line.trim(), index + 1)
      readable.push(line)
    } catch {
      unreadable.push({ index, line })
    }
  })
  return { messages: parseVaultMessages(readable.join('\n')), unreadable }
}

/** The messages file text with the unreadable lines put back at their positions (after the last message when the list is shorter). */
function serializeVaultMessagesKeeping(messages: VaultChatMessage[], unreadable: ReadonlyArray<{ index: number; line: string }>): string {
  const lines = messages.map((message) => JSON.stringify(message))
  for (const { index, line } of unreadable) lines.splice(Math.min(index, lines.length), 0, line)
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}

export function nextChatId() {
  return createChatId(timestampFileStem(nowDate().toISOString()))
}

export function isAssistantLocalThreadId(id: string) {
  return id.startsWith('__LOCALID_')
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function invalidValueLabel(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return String(value)
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function chatWriteLockKey(root: string, remoteId: string) {
  return `${trimTrailingSlashes(root)}:${remoteId}`
}

function withChatWriteLock<T>(root: string, remoteId: string, write: () => Promise<T>): Promise<T> {
  const key = chatWriteLockKey(root, remoteId)
  return chatWriteLocks.run(key, write)
}

function isoFromCreatedAt(value: ThreadMessage['createdAt']) {
  if (value instanceof Date) return value.toISOString()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? nowDate().toISOString() : date.toISOString()
}

function textFromThreadMessage(message: Pick<ThreadMessage, 'content'>, options: { preserveWhitespace?: boolean } = {}) {
  const separator = options.preserveWhitespace ? '\n' : ' '
  const text = message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join(separator)
  if (options.preserveWhitespace) return text
  return text
    .replace(/\s+/g, ' ')
    .trim()
}

function isEmptyObject(value: unknown) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)
}

function cleanedMetadata(metadata: ThreadMessage['metadata']): ThreadMessage['metadata'] | undefined {
  if (!metadata) return undefined
  const entries = Object.entries(metadata).filter(([, value]) => {
    if (value == null) return false
    if (Array.isArray(value) && value.length === 0) return false
    if (isEmptyObject(value)) return false
    return true
  })
  return entries.length > 0 ? Object.fromEntries(entries) as ThreadMessage['metadata'] : undefined
}

function metadataWithoutReadableFields(metadata: ThreadMessage['metadata']): ThreadMessage['metadata'] | undefined {
  const custom = metadata?.custom ? { ...metadata.custom } : undefined
  if (custom) {
    delete custom.model_response
  }
  return cleanedMetadata({
    ...metadata,
    ...(custom ? { custom } : { custom: undefined }),
    submittedFeedback: undefined,
  } as ThreadMessage['metadata'])
}

function metadataFromVaultMessage(message: VaultChatMessage): ThreadMessage['metadata'] {
  return {
    ...(message.metadata ?? {}),
    custom: {
      ...(message.metadata?.custom ?? {}),
      ...(message.model_response ? { model_response: message.model_response } : {}),
    },
    ...(message.feedback ? { submittedFeedback: { type: message.feedback } } : {}),
  } as ThreadMessage['metadata']
}

function hasRunSettings(value: StoredMessageRepositoryItem['runConfig']) {
  return Boolean(value && Object.keys(value).length > 0)
}

function hasOwnKey(value: object, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function isCompleteMessage(message: ThreadMessage) {
  return !message.status || message.status.type === 'complete'
}

function numericModelResponseField(value: unknown, key: string) {
  if (!value || typeof value !== 'object') return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined
}

export function titleFromRepository(repository: StoredMessageRepository) {
  const text = repository.messages
    .map((item) => item.message)
    .find((message) => message.role === 'user')
  return text ? stripBidiControls(textFromThreadMessage(text)).slice(0, 52) || untitledChatTitle : untitledChatTitle
}

export function messageToVault(item: StoredMessageRepositoryItem): VaultChatMessage {
  const { message } = item
  const metadata = metadataWithoutReadableFields(message.metadata)
  const modelResponse = message.metadata?.custom?.model_response
  const feedback = message.metadata?.submittedFeedback?.type
  const inputTokens = numericModelResponseField(modelResponse, 'input_tokens')
  const outputTokens = numericModelResponseField(modelResponse, 'output_tokens')
  const cachedTokens = numericModelResponseField(modelResponse, 'cached_tokens')
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: isoFromCreatedAt(message.createdAt),
    parent_message_id: item.parentId ?? null,
    status: message.status ?? { type: 'complete', reason: 'stop' },
    ...(message.attachments?.length ? { attachments: message.attachments.map(idOnlyChatAttachment) } : {}),
    ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
    ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
    ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {}),
    ...(modelResponse ? { model_response: modelResponse } : {}),
    ...(feedback ? { feedback } : {}),
    ...(metadata ? { metadata } : {}),
    ...(hasRunSettings(item.runConfig) ? { run_settings: item.runConfig } : {}),
  }
}

/** The attachment ids among `values`, sorted and unique. */
function sortedAttachmentIds(values: Iterable<unknown>): string[] {
  return uniqueSorted([...values].filter((value): value is string => typeof value === 'string' && isPoutineId(value, 'source')))
}

function chatAttachmentIds(lists: readonly (readonly VaultChatAttachment[] | undefined)[]): string[] {
  return sortedAttachmentIds(lists.flatMap((list) => (list ?? []).map((attachment) => attachment.id)))
}

/** Attachment ids a message holds: its attachments and the poutine://object links in its text. */
function messageAttachmentIds(message: VaultChatMessage): string[] {
  return [...chatAttachmentIds([message.attachments]), ...sortedAttachmentIds(objectReferenceIdsInMarkdown(textFromThreadMessage(message, { preserveWhitespace: true })))]
}

function chatSummaryFromMessages(messages: VaultChatMessage[]) {
  return {
    messageCount: messages.length,
    sentMessageCount: messages.filter((message) => message.role === 'user').length,
    receivedMessageCount: messages.filter((message) => message.role === 'assistant').length,
    sourceIds: sortedAttachmentIds(messages.flatMap(messageAttachmentIds)),
  }
}

/** Every attachment id the chat holds: its messages' (the summary: attachments and poutine://object links in text), its queued prompts', its context's. */
function chatReferencedAttachmentIds(chat: VaultChatFile, summaryAttachmentIds: readonly string[]): string[] {
  const queued = chat.queue?.items ?? []
  const contextValues = [chat.context, ...queued.map((item) => item.context)].flatMap((context) => Object.values(context ?? {}))
  return sortedAttachmentIds([...summaryAttachmentIds, ...chatAttachmentIds(queued.map((item) => item.attachments)), ...contextValues])
}

function chatWithSummary(chat: VaultChatFile): VaultChatFile {
  return { ...chat, ...chatSummaryFromMessages(chat.messages) }
}

function appendMessageSummary(chat: VaultChatFile, message: VaultChatMessage): VaultChatFile {
  return {
    ...chat,
    messageCount: (chat.messageCount ?? chat.messages.length) + 1,
    sentMessageCount: (chat.sentMessageCount ?? chat.messages.filter((item) => item.role === 'user').length) + (message.role === 'user' ? 1 : 0),
    receivedMessageCount: (chat.receivedMessageCount ?? chat.messages.filter((item) => item.role === 'assistant').length) + (message.role === 'assistant' ? 1 : 0),
    sourceIds: sortedAttachmentIds([...(chat.sourceIds ?? chat.messages.flatMap(messageAttachmentIds)), ...messageAttachmentIds(message)]),
  }
}

function summaryFromChat(chat: VaultChatFile) {
  const messageSummary = chatSummaryFromMessages(chat.messages)
  return {
    messageCount: chat.messageCount ?? messageSummary.messageCount,
    sentMessageCount: chat.sentMessageCount ?? messageSummary.sentMessageCount,
    receivedMessageCount: chat.receivedMessageCount ?? messageSummary.receivedMessageCount,
    sourceIds: chat.sourceIds ?? messageSummary.sourceIds,
  }
}

function isAutoGeneratedEmptyChatTitle(title: string | undefined) {
  const normalized = title?.trim()
  return !normalized || normalized === untitledChatTitle
}

function titleForAppendedMessage(existing: VaultChatFile | null | undefined, item: StoredMessageRepositoryItem) {
  const messageTitle = titleFromRepository({ messages: [item] })
  if (!existing) return messageTitle
  const existingSummary = summaryFromChat(existing)
  if (
    existingSummary.messageCount === 0 &&
    item.message.role === 'user' &&
    existing.manualTitle !== true &&
    isAutoGeneratedEmptyChatTitle(existing.title)
  ) {
    return messageTitle
  }
  return existing.title || messageTitle
}

export function repositoryToVaultChat(
  remoteId: string,
  repository: StoredMessageRepository,
  options: { title?: string; existing?: VaultChatFile; context?: VaultChatContext; queue?: VaultChatQueue } = {},
): VaultChatFile {
  const now = nowDate().toISOString()
  const title = options.existing?.manualTitle === true
    ? options.existing.title
    : options.title?.trim() || options.existing?.title || titleFromRepository(repository)
  return chatWithSummary({
    format: 'poutine.chat.v1',
    id: remoteId,
    title,
    manualTitle: options.existing?.manualTitle === true,
    archived: options.existing?.archived === true,
    pinned: options.existing?.pinned === true,
    createdAt: options.existing?.createdAt ?? now,
    updatedAt: now,
    currentMessageId: repository.headId,
    context: cleanedChatContext(options.context ?? options.existing?.context),
    queue: cleanedChatQueue(options.queue ?? options.existing?.queue),
    messages: repository.messages.map((item) => messageToVault(item)),
  })
}

function cleanedAgentRuns(raw: unknown): Pick<VaultChatContext, 'agentRuns'> {
  const runs = codingAgentRunsFrom(raw)
  return Object.keys(runs).length > 0 ? { agentRuns: runs } : {}
}

function cleanedChatContext(context?: VaultChatContext) {
  if (!context) return undefined
  const next: VaultChatContext = {
    ...(context.personId ? { personId: context.personId } : {}),
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.taskId ? { taskId: context.taskId } : {}),
    ...(context.noteId ? { noteId: context.noteId } : {}),
    ...(context.noteExcerpt?.trim() ? { noteExcerpt: context.noteExcerpt.trim() } : {}),
    ...(context.transcriptId ? { transcriptId: context.transcriptId } : {}),
    ...(context.paperId ? { paperId: context.paperId } : {}),
    ...(context.sourceId ? { sourceId: context.sourceId } : {}),
    ...(context.chatId ? { chatId: context.chatId } : {}),
    ...(context.date ? { date: context.date } : {}),
    ...(context.objectKind && isObjectKind(context.objectKind) && context.objectId ? { objectKind: context.objectKind, objectId: context.objectId } : {}),
    ...(context.mode === 'extract_tasks' ? { mode: context.mode } : {}),
    ...(context.model?.provider && context.model.model ? { model: chatContextModel(context.model) } : {}),
    ...cleanedAgentRuns(context.agentRuns),
  }
  return Object.keys(next).length > 0 ? next : undefined
}


function cleanedChatQueue(queue?: VaultChatQueue): VaultChatQueue | undefined {
  if (!queue) return undefined
  const contextWindow = queue.contextWindow?.key
    ? {
      key: queue.contextWindow.key,
      contextFull: Boolean(queue.contextWindow.contextFull),
      ...(queue.contextWindow.message ? { message: queue.contextWindow.message } : {}),
      ...(queue.contextWindow.metadata && Object.keys(queue.contextWindow.metadata).length > 0 ? { metadata: queue.contextWindow.metadata } : {}),
      updatedAt: queue.contextWindow.updatedAt,
    }
    : undefined
  const items = queue.items
    .map((item) => {
      const context = cleanedChatContext(item.context)
      return {
        id: item.id,
        text: item.text.trim(),
        ...(item.attachments?.length ? { attachments: item.attachments.map(idOnlyChatAttachment) } : {}),
        ...queuedPromptContext(context, item.model),
        createdAt: item.createdAt,
      }
    })
    .filter((item) => item.text || item.attachments?.length)
  return items.length > 0 || queue.dequeueEnabled === false || contextWindow?.contextFull
    ? { dequeueEnabled: queue.dequeueEnabled, items, ...(contextWindow ? { contextWindow } : {}) }
    : undefined
}

export function repositoryFromVaultChat(chat: VaultChatFile): StoredMessageRepository {
  return {
    headId: chat.currentMessageId ?? undefined,
    messages: chat.messages.map(vaultMessageToRepositoryItem),
  }
}

export function vaultMessageToRepositoryItem(message: VaultChatMessage): StoredMessageRepositoryItem {
  return {
    message: {
      id: message.id,
      role: message.role,
      content: message.content,
      createdAt: new Date(message.createdAt),
      metadata: metadataFromVaultMessage(message),
      attachments: (message.attachments ?? []).map(idOnlyChatAttachment),
      status: message.status,
    } as ThreadMessage,
    parentId: message.parent_message_id ?? null,
    runConfig: message.run_settings,
  }
}

export function parseVaultChat(raw: string): VaultChatFile {
  const parsed = decodeJsonOrThrow(raw, isRecordAs<VaultChatFile>)
  if (parsed.format !== 'poutine.chat.v1' || !Array.isArray(parsed.messages)) {
    throw new Error('Unsupported chat file format.')
  }
  if (!isPoutineId(parsed.id, 'chat')) throw new Error(`Invalid chat id: ${parsed.id}`)
  // These keys are not part of the current chat file. A file that still has one is rejected.
  const legacyKeys = ['status', 'manual_title', 'created_at', 'updated_at', 'message_count', 'sent_message_count', 'received_message_count', 'search_text', 'current_message_id']
    .filter((key) => hasOwnKey(parsed, key))
  if (legacyKeys.length > 0) throw new Error(`Unsupported chat metadata keys: ${legacyKeys.join(', ')}`)
  if (!isNonEmptyString(parsed.createdAt)) throw new Error('Missing chat createdAt.')
  if (!isNonEmptyString(parsed.updatedAt)) throw new Error('Missing chat updatedAt.')
  if (parsed.currentMessageId !== undefined && parsed.currentMessageId !== null && !isNonEmptyString(parsed.currentMessageId)) {
    throw new Error(`Invalid current message id: ${invalidValueLabel(parsed.currentMessageId)}`)
  }
  // An unknown provider is not mapped to another one: the file is invalid, as any malformed one is.
  const contextModel = parsed.context?.model
  if (contextModel && !isProviderKind(contextModel.provider)) throw new Error(`Unsupported chat model provider: ${invalidValueLabel(contextModel.provider)}`)
  for (const message of parsed.messages) {
    if (!isNonEmptyString(message.id)) throw new Error(`Invalid message id: ${invalidValueLabel(message.id)}`)
    if (!Array.isArray(message.content)) throw new Error(`Invalid message content: ${message.id}`)
    if (!message.status) throw new Error(`Missing message status: ${message.id}`)
    if (message.parent_message_id !== undefined && message.parent_message_id !== null && !isNonEmptyString(message.parent_message_id)) {
      throw new Error(`Invalid parent message id: ${invalidValueLabel(message.parent_message_id)}`)
    }
  }
  // An old file's searchText is not read: the index takes message text from the .jsonl, and the next write drops the key.
  const { searchText: _unread, ...current } = parsed as VaultChatFile & { searchText?: unknown }
  return { ...current, pinned: parsed.pinned === true }
}

export function serializeVaultChat(chat: VaultChatFile) {
  return `${JSON.stringify(chat, null, 2)}\n`
}

export function isCurrentChatFilePath(path: string) {
  return isChatMetadataFilePath(path)
}

function timestampFileStem(value: string) {
  const date = new Date(value)
  const safeDate = Number.isNaN(date.getTime()) ? nowDate() : date
  return localCompactDateTime(safeDate, '_')
}

export type VaultChatFileRecord = {
  chat: VaultChatFile
  path: string
  updatedAt?: string
  /** The chat's message text for search, read from its .jsonl by the index reader. */
  messageText?: string
}

export function vaultChatFileRecordFromText(raw: string, path: string, updatedAt?: string): VaultChatFileRecord {
  return { chat: parseVaultChat(raw), path, updatedAt }
}

/**
 * The chat's metadata and messages as they are on disk (READ-2): an absent metadata file is
 * "no chat" (null); an unreadable or malformed file, or a messages file that is missing while
 * the metadata counts messages, throws, so no caller writes over a chat it could not read.
 */
async function readChatRecord(root: string, remoteId: string): Promise<VaultChatFileRecord | null> {
  const metadata = await readChatMetadata(root, remoteId)
  if (!metadata) return null
  const messagesPath = chatMessagesPath(metadata.path)
  const rawMessages = await readVaultTextIfPresent(messagesPath)
  noteChatMessagesFileText(messagesPath, rawMessages)
  if (rawMessages === null && summaryFromChat(metadata.chat).messageCount > 0) {
    throw unreadableFileError(messagesPath, 'the chat lists messages but its messages file is missing')
  }
  return { chat: { ...metadata.chat, messages: parseVaultMessages(rawMessages ?? '') }, path: metadata.path }
}

export function chatMetadataFromRecord(record: VaultChatFileRecord): VaultChatMetadata {
  const { chat, path } = record
  const summary = summaryFromChat(chat)
  return {
    remoteId: chat.id,
    archived: chat.archived === true,
    title: chat.title,
    pinned: chat.pinned === true,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: summary.messageCount,
    sentMessageCount: summary.sentMessageCount,
    receivedMessageCount: summary.receivedMessageCount,
    path,
    ...(chat.startedOnDeviceId ? { startedOnDeviceId: chat.startedOnDeviceId } : {}),
    ...(chat.startedOnDeviceName ? { startedOnDeviceName: chat.startedOnDeviceName } : {}),
    ...(record.messageText !== undefined ? { messageText: record.messageText } : {}),
    sourceIds: chatReferencedAttachmentIds(chat, summary.sourceIds),
    context: chat.context,
    projectId: chat.context?.projectId,
  }
}

export function chatMetadataListFromRecords(records: VaultChatFileRecord[]): VaultChatMetadata[] {
  return records
    .map(chatMetadataFromRecord)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || compareCodePoints(b.updatedAt ?? '', a.updatedAt ?? ''))
}

async function readChat(root: string, remoteId: string): Promise<VaultChatFileRecord | null> {
  return readChatRecord(root, remoteId)
}

function chatFileForId(raw: string, remoteId: string, path: string): VaultChatFile {
  const chat = parseVaultChat(raw)
  if (chat.id !== remoteId) throw new Error(`${path} holds chat ${chat.id}, not ${remoteId}; it was left unchanged.`)
  return chat
}

/** The one lock of a chat's writers: its write lock, then ownership from its metadata file (READ-3). No file: a new chat, stamped by newVaultChatFile. */
function withOwnedChatWrite<T>(root: string, remoteId: string, write: () => Promise<T>): Promise<T> {
  return withChatWriteLock(root, remoteId, async () => {
    const existing = await readChatMetadata(root, remoteId)
    const locked = existing ? chatLockReason(existing.chat) : null
    if (locked !== null) throw new ChatLockedError(locked)
    return write()
  })
}

/** The chat's metadata file: null only when it is absent (or empty); unreadable or malformed throws (READ-2). */
async function readChatMetadata(root: string, remoteId: string): Promise<VaultChatFileRecord | null> {
  if (!isPoutineId(remoteId, 'chat')) return null
  if (!root || root === noVaultSelectedLabel) return null
  const path = chatFilePath(root, remoteId)
  const raw = await readVaultTextIfPresent(path)
  if (raw === null || !raw.trim()) return null
  return { chat: chatFileForId(raw, remoteId, path), path }
}

function chatMetadataFileText(chat: VaultChatFile) {
  return serializeVaultChat({ ...chat, ...summaryFromChat(chat), messages: [] })
}

/** A metadata file's content apart from `updatedAt`: a write that would change only the time is skipped. */
function chatMetadataSignature(chat: VaultChatFile) {
  const { updatedAt: _updatedAt, ...rest } = { ...chat, ...summaryFromChat(chat), messages: [] }
  void _updatedAt
  return JSON.stringify(rest)
}

/**
 * Updates a chat's metadata file from what is on disk when the write runs (READ-3): the
 * update gets the current file (null when absent) and returns the next one, and the write is
 * compare-before-write through the vault write queue (STORE-9), so a change another window
 * made in between is re-read and kept, never overwritten. An unreadable or malformed file
 * throws and is left unchanged (READ-2). Fields the update does not touch, unknown ones
 * included, are kept (STORE-4). Returns whether it wrote.
 */
async function updateChatMetadataFile(
  root: string,
  remoteId: string,
  update: (existing: VaultChatFile | null, now: string) => VaultChatFile | null,
): Promise<boolean> {
  const path = chatFilePath(root, remoteId)
  const now = nowDate().toISOString()
  const result = await updateVaultTextFile(path, {
    next: (current) => {
      const existing = current?.trim() ? chatFileForId(current, remoteId, path) : null
      const next = update(existing, now)
      if (!next) return null
      if (existing && chatMetadataSignature(existing) === chatMetadataSignature(next)) return null
      return chatMetadataFileText({ ...next, updatedAt: now })
    },
  })
  return result.written
}

type ChatMessagesWrite = {
  /** The chat's messages after the write (or as they were, when nothing changed). */
  messages: VaultChatMessage[]
  written: boolean
  /** Puts the previous text back, only while the file still holds what this write left. */
  undo: () => Promise<void>
}

/**
 * Rewrites a chat's messages file from what is on disk when the write runs: `transform` gets
 * the messages there now and returns the next list (null: no change). Compare-before-write
 * like {@link updateChatMetadataFile}, so a line another window appended in between is
 * re-read, never lost. A malformed line throws and nothing is written (STORE-4).
 */
async function updateChatMessagesFile(
  messagesPath: string,
  transform: (messages: VaultChatMessage[]) => VaultChatMessage[] | null,
): Promise<ChatMessagesWrite> {
  const state: { messages: VaultChatMessage[]; previous: string | null; text: string } = { messages: [], previous: null, text: '' }
  const result = await updateVaultTextFile(messagesPath, {
    next: (current) => {
      noteChatMessagesFileText(messagesPath, current)
      const { messages, unreadable } = parseVaultMessagesKeepingUnreadable(current ?? '')
      if (unreadable.length > 0) poutineRuntimeLogger.warn('chat.messages_unreadable_kept', { path: messagesPath, lines: unreadable.length })
      const next = transform(messages)
      state.messages = next ?? messages
      state.previous = current
      if (!next) return null
      state.text = serializeVaultMessagesKeeping(next, unreadable)
      return state.text
    },
  })
  if (result.written) noteChatMessagesFileText(messagesPath, state.text)
  return {
    messages: state.messages,
    written: result.written,
    undo: async () => {
      if (!result.written) return
      if (state.previous !== null) {
        await writeVaultTextIfUnchanged(messagesPath, state.previous, contentRevision(state.text)).catch((error) => logRuntimeError('chat.undo_failed', error))
        return
      }
      const current = await readVaultTextIfPresent(messagesPath).catch((error: unknown) => { logRuntimeError('chat.undo_read_failed', error) })
      if (current === state.text) await corePlatformApi()?.deleteFile(messagesPath).catch((error) => logRuntimeError('chat.undo_failed', error))
    },
  }
}

/** Every key {@link messageToVault} writes; any other key on a stored message is kept when it is replaced. */
const vaultChatMessageKeys = new Set([
  'id', 'role', 'content', 'createdAt', 'parent_message_id', 'status', 'attachments',
  'input_tokens', 'output_tokens', 'cached_tokens', 'model_response', 'feedback', 'metadata', 'run_settings',
])

function normalizedMessageSignature(message: VaultChatMessage) {
  return JSON.stringify(messageToVault(vaultMessageToRepositoryItem(message)))
}

/**
 * `metadata.custom` entries the chat file owns, written only by {@link setVaultChatMessageCustomField}
 * (never from a thread's copy, which keeps the value it loaded): the task-draft review.
 */
export const vaultOwnedChatMessageCustomKeys: readonly string[] = ['task_extraction_review']

/** The thread's version of a stored message, keeping what only the stored one has: keys this
 *  build does not write, `metadata.custom` entries the thread never held and the ones the file
 *  owns (STORE-4). */
function mergedChatMessage(stored: VaultChatMessage, incoming: VaultChatMessage): VaultChatMessage {
  const unknown = Object.fromEntries(Object.entries(stored).filter(([key]) => !vaultChatMessageKeys.has(key)))
  const storedCustom = stored.metadata?.custom ?? {}
  const incomingCustom: Record<string, unknown> = { ...(incoming.metadata?.custom ?? {}) }
  for (const key of vaultOwnedChatMessageCustomKeys) delete incomingCustom[key]
  const keepStored = Object.keys(storedCustom).some((key) => !(key in incomingCustom))
  const metadata = keepStored || Object.keys(incomingCustom).length !== Object.keys(incoming.metadata?.custom ?? {}).length
    ? { ...(incoming.metadata ?? {}), custom: { ...storedCustom, ...incomingCustom } } as VaultChatMessage['metadata']
    : incoming.metadata
  // A message's parent never changes (an edit is a new message): a thread that loaded only
  // a page holds its oldest messages as roots, and that root is never written back.
  const parent = incoming.parent_message_id ?? stored.parent_message_id ?? null
  return { ...unknown, ...incoming, parent_message_id: parent, ...(metadata ? { metadata } : {}) }
}

/** The stored messages with `changed` applied by id (new ones appended); null when nothing differs. */
function mergeChangedMessages(stored: VaultChatMessage[], changed: readonly VaultChatMessage[]): VaultChatMessage[] | null {
  const next = [...stored]
  const indexById = new Map(next.map((message, index) => [message.id, index]))
  let modified = false
  for (const message of changed) {
    const index = indexById.get(message.id)
    const existing = index === undefined ? undefined : next[index]
    if (index === undefined || existing === undefined) {
      indexById.set(message.id, next.length)
      next.push(message)
      modified = true
      continue
    }
    const merged = mergedChatMessage(existing, message)
    if (normalizedMessageSignature(merged) === normalizedMessageSignature(existing)) continue
    next[index] = merged
    modified = true
  }
  return modified ? next : null
}

type ChatThreadBaseline = { headId?: string; messages: Map<string, string> }

/** Per window: what each chat's thread loaded from disk or last wrote there, by vault and chat id. */
const chatThreadBaselines = new Map<string, ChatThreadBaseline>()

/** Per messages file: whether the text this window last read or wrote ended in a newline (FR47). Every reader of a messages file reports what it read here. */
const messagesFileEndsWithNewline = boundedCache<string, boolean>(500)

export function noteChatMessagesFileText(path: string, text: string | null) {
  messagesFileEndsWithNewline.set(path, !text || text.endsWith('\n'))
}

function repositoryItemSignature(item: StoredMessageRepositoryItem) {
  return normalizedMessageSignature(messageToVault(item))
}

/**
 * Records what this window's thread for a chat holds as loaded from disk (the thread
 * history's load). A repository save then writes only the messages that changed since, so a
 * thread holding a page of a long chat, or a copy another window has extended since, never
 * drops or rewrites messages it did not change (STORE-4).
 */
export function recordChatThreadBaseline(root: string, remoteId: string, repository: StoredMessageRepository) {
  chatThreadBaselines.set(chatWriteLockKey(root, remoteId), {
    headId: repository.headId ?? undefined,
    messages: new Map(repository.messages.map((item) => [item.message.id, repositoryItemSignature(item)])),
  })
}

/**
 * Messages just read from disk join the thread's baseline when one exists, and only
 * if that id was not already loaded. A later save then treats them as unchanged unless
 * this thread edits them, instead of merging the newly loaded page over the file.
 */
export function noteChatThreadBaselineMessages(root: string, remoteId: string, items: readonly StoredMessageRepositoryItem[]) {
  const baseline = chatThreadBaselines.get(chatWriteLockKey(root, remoteId))
  if (!baseline) return
  for (const item of items) {
    if (!baseline.messages.has(item.message.id)) baseline.messages.set(item.message.id, repositoryItemSignature(item))
  }
}

function rememberThreadMessages(root: string, remoteId: string, items: readonly StoredMessageRepositoryItem[], headId: string | null | undefined) {
  const key = chatWriteLockKey(root, remoteId)
  const baseline = chatThreadBaselines.get(key) ?? { messages: new Map<string, string>() }
  for (const item of items) baseline.messages.set(item.message.id, repositoryItemSignature(item))
  if (headId) baseline.headId = headId
  chatThreadBaselines.set(key, baseline)
}

export async function readVaultChatMetadataFile(path: string): Promise<VaultChatMetadata | null> {
  const api = platformApi()
  if (!api?.readFile || !isCurrentChatFilePath(path)) return null
  const raw = await api.readFile(path)
  if (!raw.trim()) return null
  return chatMetadataFromRecord({ chat: parseVaultChat(raw), path })
}

export async function loadVaultChatMetadata(root: string, remoteId: string): Promise<VaultChatMetadata | null> {
  const record = await readChatMetadata(root, remoteId)
  return record ? chatMetadataFromRecord(record) : null
}

export async function loadVaultChatRepository(root: string, remoteId: string): Promise<StoredMessageRepository> {
  const record = await readChat(root, remoteId)
  return record ? repositoryFromVaultChat(record.chat) : { messages: [] }
}

export async function loadVaultChatContext(root: string, remoteId: string): Promise<VaultChatContext | undefined> {
  const record = await readChatMetadata(root, remoteId)
  return record?.chat.context
}

export async function loadVaultChatQueue(root: string, remoteId: string): Promise<VaultChatQueue | undefined> {
  const record = await readChatMetadata(root, remoteId)
  return record?.chat.queue
}

export async function readVaultChatText(root: string, remoteId: string) {
  const record = await readChat(root, remoteId)
  return record ? serializeVaultChat(record.chat) : ''
}

function upsertChatMessage(messages: VaultChatMessage[], message: VaultChatMessage): VaultChatMessage[] {
  const index = messages.findIndex((item) => item.id === message.id)
  if (index < 0) return [...messages, message]
  const next = [...messages]
  const existing = messages[index]
  if (existing) next[index] = mergedChatMessage(existing, message)
  return next
}

function appendedChatMetadata(remoteId: string, current: VaultChatFile | null, item: StoredMessageRepositoryItem, message: VaultChatMessage, now: string): VaultChatFile {
  const base = current ?? newVaultChatFile(remoteId, '', now)
  return appendMessageSummary({
    ...base,
    title: titleForAppendedMessage(current, item),
    currentMessageId: message.id,
  }, message)
}

/**
 * A messages file whose last line was cut off (a crash or a sync mid-append) does not end in a
 * newline. The next line then starts on a line of its own ("\n" first), so a new message is
 * never merged into the broken fragment and lost; the fragment stays in the file (never dropped)
 * and is reported. An append reads the file only when this window has not seen it end in a
 * newline yet (a read or its own write), so streaming appends stay metadata-only.
 */
function tornTailSeparator(messagesPath: string, current: string | null): string {
  noteChatMessagesFileText(messagesPath, current)
  if (!current || current.endsWith('\n')) return ''
  const tail = current.slice(current.lastIndexOf('\n') + 1)
  poutineRuntimeLogger.warn('chat.messages_torn_tail', { path: messagesPath, tailLength: tail.length })
  return '\n'
}

export async function appendVaultChatMessage(root: string, remoteId: string, item: StoredMessageRepositoryItem) {
  await withOwnedChatWrite(root, remoteId, async () => {
    const api = platformApi()
    if (!api?.writeFile || !api.appendFile) throw new Error('Chat storage requires writeFile and appendFile.')

    const existing = await readChatMetadata(root, remoteId)
    const message = messageToVault(item)
    const path = existing?.path ?? chatFilePath(root, remoteId)
    const messagesPath = chatMessagesPath(path)
    const updatesCurrentMessage = existing?.chat.currentMessageId === message.id
    if (updatesCurrentMessage && isCompleteMessage(item.message)) {
      // The streamed message completed: its final version replaces the in-progress lines.
      const write = await updateChatMessagesFile(messagesPath, (messages) => upsertChatMessage(messages, message))
      try {
        await updateChatMetadataFile(root, remoteId, (current, now) => ({
          ...(current ?? existing?.chat ?? newVaultChatFile(remoteId, '', now)),
          ...chatSummaryFromMessages(write.messages),
          currentMessageId: message.id,
        }))
      } catch (error) {
        await write.undo()
        throw error
      }
      rememberThreadMessages(root, remoteId, [item], message.id)
      notifyChatListChanged({ remoteId, action: 'upsert', path })
      return
    }
    // The first message of a chat: its metadata file exists before its messages file does, so a crash between the two leaves a chat with no messages, never a messages file no list shows (A6).
    const createdMetadata = existing === null
    if (createdMetadata) await updateChatMetadataFile(root, remoteId, (current, now) => current ?? newVaultChatFile(remoteId, '', now))
    const separator = messagesFileEndsWithNewline.get(messagesPath) === true ? '' : tornTailSeparator(messagesPath, await readVaultTextIfPresent(messagesPath))
    const line = separator + JSON.stringify(message) + '\n'
    try {
      await api.appendFile(messagesPath, line)
      noteChatMessagesFileText(messagesPath, line)
      await updateChatMetadataFile(root, remoteId, (current, now) => (
        // A later line for the current, still streaming message: already counted.
        updatesCurrentMessage && current ? current : appendedChatMetadata(remoteId, current, item, message, now)
      ))
    } catch (error) {
      await rollbackAppendedChatFile(api, messagesPath, line)
      if (createdMetadata) await api.deleteFile?.(path).catch((caught) => logRuntimeError('chat.rollback_failed', caught))
      throw error
    }
    rememberThreadMessages(root, remoteId, [item], message.id)
    notifyChatListChanged({ remoteId, action: 'upsert', path })
  })
}

/** Changes a chat's metadata under its write lock, from the file as it is on disk (an absent chat is created as `newTitle`). */
async function patchVaultChatMetadata(root: string, remoteId: string, patch: (chat: VaultChatFile) => VaultChatFile, newTitle = untitledChatTitle) {
  // A thread not yet saved (assistant-ui's local id) has no chat file to change.
  if (!isPoutineId(remoteId, 'chat')) return false
  await withOwnedChatWrite(root, remoteId, async () => {
    const written = await updateChatMetadataFile(root, remoteId, (existing, now) => patch(existing ?? newVaultChatFile(remoteId, newTitle, now)))
    if (written) notifyChatListChanged({ remoteId, action: 'upsert', path: chatFilePath(root, remoteId) })
  })
  return true
}

/** The user's rename: the title stays until they rename the chat again. */
export function renameVaultChat(root: string, remoteId: string, title: string) {
  return patchVaultChatMetadata(root, remoteId, (chat) => ({ ...chat, title, manualTitle: true }), title)
}

/** A title the app derived (assistant-ui's generated title): never replaces one the user chose. */
export async function setVaultChatGeneratedTitle(root: string, remoteId: string, title: string) {
  const shown = stripBidiControls(title)
  try {
    return await patchVaultChatMetadata(root, remoteId, (chat) => (chat.manualTitle === true ? chat : { ...chat, title: shown }), shown)
  } catch (error) {
    // Not a person's action: another device's chat keeps its title.
    if (error instanceof ChatLockedError) return false
    throw error
  }
}

export function setVaultChatPinned(root: string, remoteId: string, pinned: boolean) {
  return patchVaultChatMetadata(root, remoteId, (chat) => ({ ...chat, pinned }))
}

export function setVaultChatArchived(root: string, remoteId: string, archived: boolean) {
  return patchVaultChatMetadata(root, remoteId, (chat) => archiveMutation(chat, archived))
}

export function setVaultChatProject(root: string, remoteId: string, projectId: string | undefined) {
  return patchVaultChatMetadata(root, remoteId, (chat) => ({
    ...chat,
    context: cleanedChatContext({ ...chat.context, projectId: projectId || undefined }),
  }))
}

/** A chat's two files, vault-relative: what a delete operation moves. */
export function chatDeleteFiles(remoteId: string): string[] {
  return [chatMetadataPath(remoteId), chatMessagesPathForId(remoteId)]
}

/** Runs `body` holding the write lock of every chat in `remoteIds`: no message lands on a chat being moved. */
export function withChatWriteLocks<T>(root: string, remoteIds: readonly string[], body: () => Promise<T>): Promise<T> {
  return remoteIds.reduce<() => Promise<T>>((inner, remoteId) => () => withChatWriteLock(root, remoteId, inner), body)()
}

export function noteChatDeleted(root: string, remoteId: string) {
  chatThreadBaselines.delete(chatWriteLockKey(root, remoteId))
  notifyChatListChanged({ remoteId, action: 'delete', path: chatFilePath(root, remoteId) })
}

export function noteChatRestored(root: string, remoteId: string) {
  notifyChatListChanged({ remoteId, action: 'upsert', path: chatFilePath(root, remoteId) })
}

/**
 * Saves what a chat's thread changed (edits, feedback, branches, a regenerated answer)
 * beside the history adapter's appends. Only messages that differ from what the thread
 * loaded or last wrote ({@link recordChatThreadBaseline}) are written, merged by id into
 * the messages on disk now: messages the thread never loaded (older pages of a long chat)
 * or that another window wrote since are kept, never dropped or replaced by a stale copy
 * (STORE-4). The queue is not written here: the chat's queue persistence owns it.
 */
export async function saveVaultChatRepository(root: string, remoteId: string, repository: StoredMessageRepository, title: string, context?: VaultChatContext) {
  if (!isPoutineId(remoteId, 'chat')) return
  await withOwnedChatWrite(root, remoteId, async () => {
    const baseline = chatThreadBaselines.get(chatWriteLockKey(root, remoteId))
    // No baseline: this is a full save of a thread that has not loaded (a new chat).
    // A baseline: a message the thread never loaded is not a local edit. Writing it
    // would merge a partial copy over the on-disk thread (STORE-4).
    const changed = baseline
      ? repository.messages.filter((item) => {
        const known = baseline.messages.get(item.message.id)
        return known !== undefined && known !== repositoryItemSignature(item)
      })
      : repository.messages
    const headId = repository.headId ?? undefined
    const headChanged = Boolean(baseline && headId && baseline.headId !== headId)
    const path = chatFilePath(root, remoteId)
    // A new chat whose id already holds messages on disk (another window or device minted the
    // same id) is refused: merging it would silently fold two conversations into one (W5). A
    // metadata-only file (a queue or project set before the first message) is this chat's own.
    if (!baseline && (await readVaultTextIfPresent(chatMessagesPath(path)))?.trim()) {
      throw new Error(`A chat with the id ${remoteId} already exists, so this new chat was not saved over it.`)
    }
    const messagesWrite = changed.length > 0
      ? await updateChatMessagesFile(chatMessagesPath(path), (messages) => mergeChangedMessages(messages, changed.map((item) => messageToVault(item))))
      : null
    let metadataWritten: boolean
    try {
      metadataWritten = await updateChatMetadataFile(root, remoteId, (existing, now) => {
        const base = existing ?? newVaultChatFile(remoteId, '', now)
        const currentMessageId = headChanged ? headId : base.currentMessageId ?? headId
        return {
          ...base,
          title: base.manualTitle === true ? base.title : title.trim() || base.title || titleFromRepository(repository),
          ...(messagesWrite?.written ? chatSummaryFromMessages(messagesWrite.messages) : {}),
          ...(currentMessageId ? { currentMessageId } : {}),
          context: cleanedChatContext(context ?? base.context),
        }
      })
    } catch (error) {
      await messagesWrite?.undo()
      throw error
    }
    rememberThreadMessages(root, remoteId, changed, headId)
    if (metadataWritten || messagesWrite?.written) notifyChatListChanged({ remoteId, action: 'upsert', path })
  })
}

/**
 * Sets one `metadata.custom` entry of one stored message (state the chat keeps about that
 * message, such as the task-draft review), from the messages file on disk under the chat's
 * write lock. Returns false when the chat is unsaved or does not hold the message yet.
 */
export async function setVaultChatMessageCustomField(root: string, remoteId: string, messageId: string, key: string, value: unknown) {
  if (!isPoutineId(remoteId, 'chat')) return false
  return withOwnedChatWrite(root, remoteId, async () => {
    const path = chatFilePath(root, remoteId)
    const write = await updateChatMessagesFile(chatMessagesPath(path), (messages) => {
      const index = messages.findIndex((message) => message.id === messageId)
      if (index < 0) return null
      const message = messages[index]
      if (!message) return null
      if (deepEqual(message.metadata?.custom?.[key], value)) return null
      const next = [...messages]
      next[index] = { ...message, metadata: { ...(message.metadata ?? {}), custom: { ...(message.metadata?.custom ?? {}), [key]: value } } }
      return next
    })
    if (write.written) notifyChatListChanged({ remoteId, action: 'upsert', path })
    return write.messages.some((message) => message.id === messageId)
  })
}

export async function saveVaultChatQueue(root: string, remoteId: string, queue: VaultChatQueue) {
  await patchVaultChatMetadata(root, remoteId, (chat) => ({ ...chat, queue: cleanedChatQueue(queue) }))
}

function replaceAttachmentIdsInMessage(message: VaultChatMessage, replaceIds: ReadonlyMap<string, string>): VaultChatMessage {
  if (!message.attachments?.length) return message
  return { ...message, attachments: message.attachments.map((attachment) => {
    const next = replaceIds.get(attachment.id)
    return next ? chatAttachmentWithSourceId(attachment, next) : attachment
  }) }
}

/** The messages file's lines, each parsed alone: a malformed line is skipped and counted. */
function parseVaultMessagesSkippingDamaged(raw: string): { messages: VaultChatMessage[]; skippedLines: number } {
  const messages: VaultChatMessage[] = []
  let skippedLines = 0
  markdownTextLines(raw).forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed) return
    try { messages.push(parseVaultMessageLine(trimmed, index + 1)) } catch { skippedLines += 1 }
  })
  return { messages, skippedLines }
}

/** The attachment ids a chat's files hold (its messages, summary and context), for Continue to copy. */
export async function chatMessageAttachmentIds(root: string, remoteId: string): Promise<string[]> {
  const metadata = await readChatMetadata(root, remoteId)
  if (!metadata) return []
  const raw = (await readVaultTextIfPresent(chatMessagesPath(metadata.path))) ?? ''
  const { messages } = parseVaultMessagesSkippingDamaged(raw)
  return sortedAttachmentIds([...chatAttachmentIds(messages.map((message) => message.attachments)), ...(metadata.chat.sourceIds ?? []), ...Object.values(metadata.chat.context ?? {})])
}

/** A new chat this device owns from the original's files: every message and branch, not the loaded page (lens-risk 1.7). A malformed line is skipped and counted. `replaceIds` maps old attachment ids to new ones; `newId` is minted by the caller when its copies of the attachments name the new chat. */
export async function copyVaultChatToNewChat(root: string, sourceId: string, replaceIds: ReadonlyMap<string, string>, newId: string = nextChatId()): Promise<{ newId: string; skippedLines: number }> {
  if (!chatDevice) throw new Error('Unable to continue a chat: this device has no identity yet.')
  const device = chatDevice
  const source = await readChatMetadata(root, sourceId)
  if (!source) throw new Error(`Unable to continue chat ${sourceId}: its file is missing.`)
  const parsed = parseVaultMessagesSkippingDamaged((await readVaultTextIfPresent(chatMessagesPath(source.path))) ?? '')
  const messages = parsed.messages.map((message) => replaceAttachmentIdsInMessage(message, replaceIds))
  const path = chatFilePath(root, newId)
  const { queue: _queue, pinned: _pinned, archived: _archived, ...kept } = source.chat
  void _queue; void _pinned; void _archived
  const context = source.chat.context
    ? { ...source.chat.context, ...Object.fromEntries(Object.entries(source.chat.context).flatMap(([key, value]) => (typeof value === 'string' && replaceIds.has(value) ? [[key, replaceIds.get(value)]] : []))) }
    : undefined
  const chat: VaultChatFile = {
    ...kept,
    id: newId,
    manualTitle: true,
    startedOnDeviceId: device.id,
    startedOnDeviceName: device.name,
    continuedFromChatId: sourceId,
    ...(context ? { context } : {}),
    ...chatSummaryFromMessages(messages),
    messages: [],
  }
  await withOwnedChatWrite(root, newId, async () => {
    const messagesText = messages.length === 0 ? '' : `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`
    const messagesWritten = await writeVaultTextIfUnchanged(chatMessagesPath(path), messagesText, null)
    if (!messagesWritten.ok) throw new Error(`Unable to continue chat ${sourceId}: the new chat's messages file already exists.`)
    // The metadata file last, so a reader never sees a chat whose messages are not there yet; `now` comes from the metadata writer.
    const written = await updateChatMetadataFile(root, newId, (existing, now) => (existing ? null : { ...chat, createdAt: now, updatedAt: now }))
    if (!written) throw new Error(`Unable to continue chat ${sourceId}: the new chat's file already exists.`)
    notifyChatListChanged({ remoteId: newId, action: 'upsert', path })
  })
  return { newId, skippedLines: parsed.skippedLines }
}
