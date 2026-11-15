import type { ThreadMessage } from '@assistant-ui/react'
import { isPoutineId } from '../domain/ids'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { corePlatformApi } from '../platform/platformApi'
import {
  appendVaultChatMessage,
  chatListChangedDetail,
  chatListChangedEvent,
  chatMessagesFilePath,
  messageToVault,
  parseVaultMessageLine,
  noteChatMessagesFileText,
  noteChatThreadBaselineMessages,
  recordChatThreadBaseline,
  loadVaultChatMetadata,
  type StoredMessageRepository,
  type StoredMessageRepositoryItem,
  type VaultChatMessage,
  vaultMessageToRepositoryItem,
} from './chatVault'
import { poutineRuntimeLogger } from './logger'
import { readVaultTextIfPresent } from './vaultFileRead'
import { boundedCache } from '../domain/boundedCache'

export type ChatMessage = StoredMessageRepositoryItem

export type ChatMessageIndexEntry = {
  id: string
  offset: number
  byteLength: number
  createdAt: string
  role: ThreadMessage['role']
}

export type ChatMessagePage = {
  messages: ChatMessage[]
  hasOlder: boolean
  oldestOffset?: number
  newestOffset?: number
  /** Messages the chat holds that could not be read: malformed lines, or all of them when the
   *  messages file is missing (FR48). The file keeps them; the chat says so instead of hiding them. */
  unreadableCount: number
}

export type Unsubscribe = () => void

type IndexedMessage = {
  entry: ChatMessageIndexEntry
  message: ChatMessage
}

type ChatMessageIndex = {
  path: string
  messages: IndexedMessage[]
  unreadableCount: number
}

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : undefined

function byteLength(value: string) {
  return textEncoder ? textEncoder.encode(value).byteLength : value.length
}

/**
 * Y13: how many vault roots keep a store and how many chats each store keeps indexed. An evicted
 * store or index is rebuilt from the files on its next use; a component that still holds an
 * evicted store keeps using it.
 */
export const chatMessageStoreBounds = { roots: 8, chatsPerRoot: 32 }

export class ChatMessageStore {
  /** The chats read lately; an evicted chat's index is read again from its file. */
  private readonly indexes = boundedCache<string, ChatMessageIndex>(chatMessageStoreBounds.chatsPerRoot)
  /** Counts every drop of an index: a read that began before a drop must not cache what it read (it may predate the change). */
  private indexGeneration = 0

  private dropIndex(chatId: string) {
    this.indexGeneration += 1
    this.indexes.invalidate(chatId)
  }
  private readonly ownAppendNotifications = new Set<string>()
  private readonly root: string

  constructor(root: string) {
    this.root = root
  }

  async readLatestMessages(chatId: string, limit: number): Promise<ChatMessagePage> {
    const index = await this.indexForChat(chatId)
    return this.pageFromSlice(index, Math.max(0, index.messages.length - limit), index.messages.length)
  }

  async readMessagesBefore(chatId: string, beforeOffset: number, limit: number): Promise<ChatMessagePage> {
    const index = await this.indexForChat(chatId)
    const beforeIndex = index.messages.findIndex((item) => item.entry.offset === beforeOffset)
    const end = beforeIndex >= 0 ? beforeIndex : index.messages.length
    return this.pageFromSlice(index, Math.max(0, end - limit), end)
  }

  async appendMessage(chatId: string, message: ChatMessage): Promise<ChatMessageIndexEntry> {
    const cached = this.indexes.get(chatId)
    const path = chatMessagesFilePath(this.root, chatId)
    this.ownAppendNotifications.add(chatId)
    try {
      await appendVaultChatMessage(this.root, chatId, message)
    } finally {
      this.ownAppendNotifications.delete(chatId)
    }
    const vaultMessage = messageToVault(message)
    const line = JSON.stringify(vaultMessage) + '\n'
    const lastEntry = cached?.messages.at(-1)?.entry
    const nextEntry = {
      id: vaultMessage.id,
      offset: lastEntry ? lastEntry.offset + lastEntry.byteLength : 0,
      byteLength: byteLength(line),
      createdAt: vaultMessage.createdAt,
      role: vaultMessage.role,
    }
    if (cached && cached.path === path) {
      const existingIndex = cached.messages.findIndex((item) => item.entry.id === vaultMessage.id)
      if (existingIndex >= 0 && vaultMessage.status?.type === 'complete') {
        this.dropIndex(chatId)
      } else {
        const item = { entry: nextEntry, message }
        if (existingIndex >= 0) cached.messages[existingIndex] = item
        else cached.messages.push(item)
      }
    }
    return {
      ...nextEntry,
      offset: cached ? nextEntry.offset : -1,
    }
  }

  subscribeToChatMessages(chatId: string, callback: (page: ChatMessagePage) => void): Unsubscribe {
    if (typeof window === 'undefined') return () => undefined
    const handleChange = (event: Event) => {
      const detail = chatListChangedDetail(event)
      if (detail.action === 'delete') return
      if (detail.remoteId && detail.remoteId !== chatId) return
      if (this.ownAppendNotifications.has(chatId)) return
      this.dropIndex(chatId)
      void (async () => {
        try {
          return callback(await this.readLatestMessages(chatId, 1))
        } catch (error) {
          poutineRuntimeLogger.exception('chat_message_store.refresh_failed', error, { chatId })
        }
      })()
    }
    window.addEventListener(chatListChangedEvent, handleChange)
    return () => window.removeEventListener(chatListChangedEvent, handleChange)
  }

  /** The thread history's load: the latest page, recorded as what the thread holds so its
   *  repository saves write only what it changes (recordChatThreadBaseline, STORE-4). */
  async latestRepository(chatId: string, limit: number): Promise<StoredMessageRepository> {
    this.dropIndex(chatId)
    const page = await this.readLatestMessages(chatId, limit)
    // A page's oldest messages answer messages it did not load: the thread roots them (its
    // repository refuses a missing parent). A save never writes that root back: a stored
    // message keeps its parent (chatVault's mergedChatMessage).
    const ids = new Set(page.messages.map((item) => item.message.id))
    const repository = {
      headId: page.messages.at(-1)?.message.id,
      messages: page.messages.map((item) => (item.parentId && !ids.has(item.parentId) ? { ...item, parentId: null } : item)),
    }
    recordChatThreadBaseline(this.root, chatId, repository)
    return repository
  }

  /** Every message of the chat's file, not the loaded page (Branch from here must not drop the older ones). Not a thread baseline. */
  async fullRepository(chatId: string): Promise<StoredMessageRepository> {
    this.dropIndex(chatId)
    const page = await this.readLatestMessages(chatId, Number.MAX_SAFE_INTEGER)
    return { headId: page.messages.at(-1)?.message.id, messages: page.messages }
  }

  /** Older messages just read from disk are unchanged, so a save does not rewrite them. */
  noteLoadedFromDisk(chatId: string, items: readonly StoredMessageRepository['messages'][number][]) {
    noteChatThreadBaselineMessages(this.root, chatId, items)
  }

  async repositoryWithOlderPage(chatId: string, current: StoredMessageRepository, beforeOffset: number, limit: number): Promise<{ repository: StoredMessageRepository; page: ChatMessagePage }> {
    const page = await this.readMessagesBefore(chatId, beforeOffset, limit)
    this.noteLoadedFromDisk(chatId, page.messages)
    const seen = new Set(page.messages.map((item) => item.message.id))
    const messages = [
      ...page.messages,
      ...current.messages.filter((item) => !seen.has(item.message.id)),
    ]
    return {
      page,
      repository: {
        ...current,
        headId: current.headId ?? messages.at(-1)?.message.id,
        messages,
      },
    }
  }

  clear(chatId?: string) {
    if (chatId) this.dropIndex(chatId)
    else { this.indexGeneration += 1; this.indexes.clear() }
  }

  private pageFromSlice(index: ChatMessageIndex, start: number, end: number): ChatMessagePage {
    const messages = index.messages.slice(start, end)
    return {
      messages: messages.map((item) => item.message),
      hasOlder: start > 0,
      oldestOffset: messages[0]?.entry.offset,
      newestOffset: messages.at(-1)?.entry.offset,
      unreadableCount: index.unreadableCount,
    }
  }

  private async indexForChat(chatId: string): Promise<ChatMessageIndex> {
    if (this.root === noVaultSelectedLabel || !isPoutineId(chatId, 'chat')) return { path: '', messages: [], unreadableCount: 0 }
    const cached = this.indexes.get(chatId)
    if (cached) return cached
    const path = chatMessagesFilePath(this.root, chatId)
    if (!corePlatformApi()?.readFile) return { path, messages: [], unreadableCount: 0 }
    // Absent: no messages yet (cached). Unreadable: throws and caches nothing, so the next
    // read tries again instead of showing the chat as empty (READ-2).
    const generation = this.indexGeneration
    const raw = await readVaultTextIfPresent(path)
    noteChatMessagesFileText(path, raw)
    const index = this.buildIndex(chatId, path, raw ?? '')
    if (raw === null) index.unreadableCount = (await loadVaultChatMetadata(this.root, chatId))?.messageCount ?? 0
    if (generation === this.indexGeneration) this.indexes.set(chatId, index)
    return index
  }

  /** One malformed line is skipped and reported, never the whole chat (the file keeps it). */
  private buildIndex(chatId: string, path: string, raw: string): ChatMessageIndex {
    const messages: IndexedMessage[] = []
    let unreadableCount = 0
    const indexById = new Map<string, number>()
    let offset = 0
    let lineNumber = 0
    for (const line of raw.split(/(?<=\n)/)) {
      lineNumber += 1
      const byteCount = byteLength(line)
      const trimmed = line.trim()
      if (!trimmed) {
        offset += byteCount
        continue
      }
      let parsed: VaultChatMessage
      try {
        parsed = parseVaultMessageLine(trimmed, lineNumber)
      } catch (error) {
        poutineRuntimeLogger.exception('chat_message_store.malformed_line_skipped', error, { chatId, line: lineNumber })
        unreadableCount += 1
        offset += byteCount
        continue
      }
      const item = {
        entry: {
          id: parsed.id,
          offset,
          byteLength: byteCount,
          createdAt: parsed.createdAt,
          role: parsed.role,
        },
        message: vaultMessageToRepositoryItem(parsed),
      }
      const existing = indexById.get(parsed.id)
      if (existing !== undefined) {
        messages[existing] = item
      } else {
        indexById.set(parsed.id, messages.length)
        messages.push(item)
      }
      offset += byteCount
    }
    return { path, messages, unreadableCount }
  }
}

const storesByRoot = boundedCache<string, ChatMessageStore>(chatMessageStoreBounds.roots)

export function chatMessageStoreFor(root: string) {
  const existing = storesByRoot.get(root)
  if (existing) return existing
  const store = new ChatMessageStore(root)
  storesByRoot.set(root, store)
  return store
}
