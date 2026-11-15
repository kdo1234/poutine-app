import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { chatMessageStoreFor, type ChatMessage, type ChatMessagePage } from '../services/chatMessageStore'
import { recordRuntimeBreadcrumb, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { errorMessage } from '../domain/errors.ts'

const defaultPageSize = 100

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]) {
  const byId = new Map<string, ChatMessage>()
  for (const message of current) byId.set(message.message.id, message)
  for (const message of incoming) byId.set(message.message.id, message)
  return Array.from(byId.values()).sort((a, b) => {
    const aTime = a.message.createdAt instanceof Date ? a.message.createdAt.getTime() : new Date(a.message.createdAt).getTime()
    const bTime = b.message.createdAt instanceof Date ? b.message.createdAt.getTime() : new Date(b.message.createdAt).getTime()
    return aTime - bTime
  })
}

function chatMessageTextLength(messages: readonly ChatMessage[]) {
  return messages.reduce((total, item) => total + item.message.content.reduce((sum, part) => (
    sum + (part.type === 'text' ? part.text.length : JSON.stringify(part).length)
  ), 0), 0)
}

export function useChatMessageWindow(chatId: string | undefined, options: { root: string; pageSize?: number }) {
  const pageSize = options.pageSize ?? defaultPageSize
  const currentLoadKey = `${options.root}:${chatId ?? ''}`
  const store = useMemo(() => chatMessageStoreFor(options.root), [options.root])
  const [loadedKey, setLoadedKey] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const [unreadableCount, setUnreadableCount] = useState(0)
  const [oldestOffset, setOldestOffset] = useState<number | undefined>()
  const [loadingInitial, setLoadingInitial] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  // Messages another device's sync added to the file after the window loaded; the open thread takes them in (finding 8).
  const [arrived, setArrived] = useState<ChatMessage[]>([])
  const messagesRef = useRef<ChatMessage[]>([])
  const loadKeyRef = useRef('')

  useEffect(() => {
    const loadKey = currentLoadKey
    loadKeyRef.current = loadKey
    let disposed = false
    const loadInitialMessages = async () => {
      await Promise.resolve()
      if (disposed || loadKeyRef.current !== loadKey) return
      setLoadedKey(loadKey)
      setMessages([])
      setArrived([])
      setHasOlder(false)
      setUnreadableCount(0)
      setOldestOffset(undefined)
      setError(null)
      if (!chatId || !options.root || options.root === noVaultSelectedLabel) return
      setLoadingInitial(true)
      recordRuntimeBreadcrumb({
        category: 'chat',
        event: 'message_window_load_start',
        details: { chatId, pageSize },
      })
      try {
        const page = await store.readLatestMessages(chatId, pageSize)
        if (disposed || loadKeyRef.current !== loadKey) return
        recordRuntimeDiagnostic({
          category: 'chat',
          event: 'message_window_load_done',
          details: {
            chatId,
            messageCount: page.messages.length,
            totalTextLength: chatMessageTextLength(page.messages),
            hasOlder: page.hasOlder,
          },
        })
        // Merge, not replace: a sync page may have landed while this read was in flight (the effect reset the window to empty first).
        setMessages((current) => mergeMessages(current, page.messages))
        setHasOlder(page.hasOlder)
        setUnreadableCount(page.unreadableCount)
        setOldestOffset(page.oldestOffset)
      } catch (nextError: unknown) {
        if (disposed || loadKeyRef.current !== loadKey) return
        recordRuntimeBreadcrumb({
          category: 'chat',
          event: 'message_window_load_error',
          details: { chatId, error: errorMessage(nextError) },
        })
        setError(nextError instanceof Error ? nextError : new Error(String(nextError)))
      } finally {
        if (!disposed && loadKeyRef.current === loadKey) setLoadingInitial(false)
      }
    }
    void loadInitialMessages()
    if (!chatId || !options.root || options.root === noVaultSelectedLabel) return () => { disposed = true }
    const unsubscribe = store.subscribeToChatMessages(chatId, (page: ChatMessagePage) => {
      if (disposed || loadKeyRef.current !== loadKey) return
      const held = new Set(messagesRef.current.map((item) => item.message.id))
      const fresh = page.messages.filter((item) => !held.has(item.message.id))
      if (fresh.length > 0) setArrived((current) => mergeMessages(current, fresh))
      setMessages((current) => mergeMessages(current, page.messages))
      setUnreadableCount(page.unreadableCount)
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [chatId, currentLoadKey, options.root, pageSize, store])

  useEffect(() => { messagesRef.current = messages }, [messages])

  const isLoadedWindowCurrent = loadedKey === currentLoadKey
  const visibleMessages = isLoadedWindowCurrent ? messages : []
  const visibleHasOlder = isLoadedWindowCurrent ? hasOlder : false
  const visibleOldestOffset = isLoadedWindowCurrent ? oldestOffset : undefined
  const visibleLoadingInitial = isLoadedWindowCurrent ? loadingInitial : false
  const visibleUnreadableCount = isLoadedWindowCurrent ? unreadableCount : 0
  const visibleError = isLoadedWindowCurrent ? error : null

  const loadOlder = useCallback(async () => {
    if (!chatId || visibleOldestOffset === undefined || loadingOlder || !visibleHasOlder) return null
    setLoadingOlder(true)
    setError(null)
    try {
      const page = await store.readMessagesBefore(chatId, visibleOldestOffset, pageSize)
      store.noteLoadedFromDisk(chatId, page.messages)
      recordRuntimeDiagnostic({
        category: 'chat',
        event: 'message_window_load_older_done',
        details: {
          chatId,
          messageCount: page.messages.length,
          totalTextLength: chatMessageTextLength(page.messages),
          hasOlder: page.hasOlder,
        },
      })
      setMessages((current) => mergeMessages(page.messages, current))
      setHasOlder(page.hasOlder)
      setOldestOffset(page.oldestOffset)
      return page
    } catch (nextError) {
      recordRuntimeBreadcrumb({
        category: 'chat',
        event: 'message_window_load_older_error',
        details: { chatId, error: errorMessage(nextError) },
      })
      setError(nextError instanceof Error ? nextError : new Error(String(nextError)))
      return null
    } finally {
      setLoadingOlder(false)
    }
  }, [chatId, loadingOlder, pageSize, store, visibleHasOlder, visibleOldestOffset])

  const appendLocalMessage = useCallback((message: ChatMessage) => {
    recordRuntimeDiagnostic({
      category: 'chat',
      event: 'message_window_append_local',
      details: {
        chatId,
        messageId: message.message.id,
        role: message.message.role,
        textLength: chatMessageTextLength([message]),
      },
    })
    setMessages((current) => mergeMessages(current, [message]))
  }, [chatId])

  return {
    messages: visibleMessages,
    arrived: isLoadedWindowCurrent ? arrived : [],
    hasOlder: visibleHasOlder,
    unreadableCount: visibleUnreadableCount,
    oldestOffset: visibleOldestOffset,
    loadOlder,
    loadingInitial: visibleLoadingInitial,
    loadingOlder,
    appendLocalMessage,
    error: visibleError,
  }
}
