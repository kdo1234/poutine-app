import {
  RuntimeAdapterProvider,
  useAui,
  useAssistantRuntime,
  useLocalRuntime,
  useRemoteThreadListRuntime,
  type ChatModelAdapter,
  type FeedbackAdapter,
  type RemoteThreadListAdapter,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from '@assistant-ui/react'
import { ThreadClient, ThreadListItemClient } from '@assistant-ui/core/store/internal'
import { AuiProvider, Derived } from '@assistant-ui/store'
import { RuntimeAdapter, getRenderComponent } from '@assistant-ui/core/react'
import { createAssistantStream } from 'assistant-stream'
import { createElement, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, useEffect, type ReactNode } from 'react'
import { useChatSourceStore, useChatDelete } from '../app/contexts/ChatRuntimeContextHooks'
import { isPoutineId } from '../domain/ids'
import {
  appendVaultChatMessage,
  ChatLockedError,
  chatLockReason,
  isAssistantLocalThreadId,
  loadVaultChatMetadata,
  nextChatId,
  renameVaultChat,
  setVaultChatGeneratedTitle,
  type StoredMessageRepositoryItem,
} from '../services/chatVault'
import { chatMessageStoreFor } from '../services/chatMessageStore'
import { trackChatMessageSave } from '../services/chatMessageSaveGate'
import { recordRuntimeBreadcrumb, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { textFromThreadMessage } from '../app/appHelpers'
import { ChatAttachmentAdapter } from '../app/chatAttachmentAdapter'
import { publishChatReplyNotSavedNotice, reportUiPromiseFailure, resolveChatReplyNotSavedNotice } from '../app/appNoticeStore'
import { errorMessage } from '../domain/errors.ts'
import { untitledChatTitle } from '../domain/chatSearch'

export type AssistantUiClient = ReturnType<typeof useAui>

export interface AssistantRuntimeHostProps {
  adapter: ChatModelAdapter
  vaultPath: string
  preferredNewChatId?: string
  rememberPrompt: (text: string) => void
  onClient: (client: AssistantUiClient) => void
}

export function ScopedThreadProvider({ threadId, children }: { threadId: string; children: ReactNode }) {
  const runtime = useAssistantRuntime()
  const [readyThreadId, setReadyThreadId] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        await runtime.threads.switchToThread(threadId)
        if (!disposed) setReadyThreadId(threadId)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return () => {
      disposed = true
    }
  }, [runtime, threadId])

  if (readyThreadId !== threadId) return null
  return <LoadedScopedThreadProvider threadId={threadId}>{children}</LoadedScopedThreadProvider>
}

function LoadedScopedThreadProvider({ threadId, children }: { threadId: string; children: ReactNode }) {
  const runtime = useAssistantRuntime()
  const threadRuntime = useMemo(() => runtime.threads.getById(threadId), [runtime, threadId])
  const threadListItemRuntime = useMemo(() => runtime.threads.getItemById(threadId), [runtime, threadId])
  const scopedAui = useAui({
    thread: ThreadClient({ runtime: threadRuntime }),
    threadListItem: ThreadListItemClient({ runtime: threadListItemRuntime }),
    composer: Derived({
      source: 'thread',
      query: {},
      get: (scoped) => scoped.thread().composer(),
    }),
  })

  return <AuiProvider value={scopedAui}>{children}</AuiProvider>
}

function threadMessageDiagnosticTextLength(message: Pick<ThreadMessage, 'content'>) {
  return message.content.reduce((sum, part) => (
    sum + (part.type === 'text' ? part.text.length : JSON.stringify(part).length)
  ), 0)
}

function latestUserPromptFromRun(messages: Parameters<ChatModelAdapter['run']>[0]['messages']) {
  const message = [...messages].reverse().find((item) => item.role === 'user')
  return message ? textFromThreadMessage(message).trim() : ''
}

function threadTitleFromMessages(messages: readonly ThreadMessage[]) {
  const text = messages
    .find((message) => message.role === 'user')
    ?.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text.slice(0, 52) : untitledChatTitle
}

/** The notice for an assistant reply that failed to save; its Retry appends the same item again and clears it on success. */
function publishReplyNotSaved(item: StoredMessageRepositoryItem, vaultPath: string, remoteIdOf: () => Promise<string>) {
  const messageId = item.message.id
  publishChatReplyNotSavedNotice(messageId, () => {
    void (async () => {
      try {
        await appendVaultChatMessage(vaultPath, await remoteIdOf(), item)
        resolveChatReplyNotSavedNotice(messageId)
      } catch (error) {
        recordRuntimeBreadcrumb({ category: 'chat', event: 'history_append_retry_error', details: { messageId, error: errorMessage(error) } })
      }
    })()
  })
}

/**
 * The history adapter's `append`: saves the message and records a failure. The returned promise never
 * rejects, because assistant-ui starts one of its appends without awaiting or catching it. The save
 * gate keeps the failure, so the model call that follows a user message still refuses (A6). A failed
 * assistant reply has no gate to stop, so it publishes the "Reply not saved" notice with Retry (UI-4).
 */
export function createHistoryAppend(vaultPath: string, remoteIdOf: () => Promise<string>) {
  return async (item: StoredMessageRepositoryItem): Promise<void> => {
    const work = (async () => {
      const remoteId = await remoteIdOf()
      recordRuntimeBreadcrumb({
        category: 'chat',
        event: 'history_append_start',
        details: {
          chatId: remoteId,
          messageId: item.message.id,
          role: item.message.role,
          textLength: threadMessageDiagnosticTextLength(item.message),
        },
      })
      try {
        await appendVaultChatMessage(vaultPath, remoteId, item)
        recordRuntimeDiagnostic({
          category: 'chat',
          event: 'history_append_done',
          details: { chatId: remoteId, messageId: item.message.id },
        })
      } catch (error) {
        recordRuntimeBreadcrumb({
          category: 'chat',
          event: 'history_append_error',
          details: { chatId: remoteId, messageId: item.message.id, error: errorMessage(error) },
        })
        throw error
      }
    })()
    // Tracked at once, before the first await, so the model call that assistant-ui starts next can wait for it (A6).
    trackChatMessageSave(item.message.id, work)
    // The failure is recorded above and kept by the gate; the caller only learns that the save ended.
    await Promise.allSettled([work])
    if (item.message.role === 'assistant') await work.catch(() => { publishReplyNotSaved(item, vaultPath, remoteIdOf) })
  }
}

export function createBrowserThreadListAdapter(vaultPath: string, deleteChat: (remoteId: string) => Promise<boolean>, getPreferredNewChatId?: () => string | undefined): RemoteThreadListAdapter {
  const localThreadIds = new Map<string, string>()
  const initialMessagePageSize = 100

  function persistedThreadId(threadId: string) {
    if (!isAssistantLocalThreadId(threadId)) return threadId
    const existing = localThreadIds.get(threadId)
    if (existing) return existing
    const preferredNewChatId = getPreferredNewChatId?.()
    const nextId = preferredNewChatId && isPoutineId(preferredNewChatId, 'chat') ? preferredNewChatId : nextChatId()
    localThreadIds.set(threadId, nextId)
    return nextId
  }

  return {
    unstable_Provider: function BrowserThreadHistoryProvider({ children }) {
      const aui = useAui()
      const history = useMemo<ThreadHistoryAdapter>(() => {
        const append = createHistoryAppend(vaultPath, async () => (await aui.threadListItem().initialize()).remoteId)
        return {
          async load() {
            const remoteId = aui.threadListItem().getState().remoteId
            if (!remoteId) return { messages: [] }
            try {
              const metadata = await loadVaultChatMetadata(vaultPath, remoteId)
              if (!metadata) return { messages: [] }
              return await chatMessageStoreFor(vaultPath).latestRepository(remoteId, initialMessagePageSize)
            } catch (error) {
              // An unreadable chat opens empty here, but every write refuses its file (READ-2),
              // so nothing is saved over it; the failure is recorded for diagnostics.
              recordRuntimeBreadcrumb({ category: 'chat', event: 'history_load_error', details: { chatId: remoteId, error: errorMessage(error) } })
              return { messages: [] }
            }
          },
          append,
        }
      }, [aui])
      const adapters = useMemo(() => ({ history }), [history])
      return <RuntimeAdapterProvider adapters={adapters}>{children}</RuntimeAdapterProvider>
    },
    // The chat lists read the read model (READ-1); assistant-ui learns a thread when it is
    // opened (`fetch`, one metadata file), never by reading every chat file up front.
    list() {
      return Promise.resolve({ threads: [] })
    },
    initialize(threadId) {
      return Promise.resolve({ remoteId: persistedThreadId(threadId), externalId: threadId })
    },
    async rename(remoteId, newTitle) {
      await renameVaultChat(vaultPath, remoteId, newTitle)
    },
    archive(remoteId) {
      void remoteId
      return Promise.resolve()
    },
    unarchive(remoteId) {
      void remoteId
      return Promise.resolve()
    },
    async delete(remoteId) {
      // The one chat delete (D5): it also removes the attachments only this chat used.
      // A refused delete already published why (its notice); a resolve would drop the thread from the list.
      if (!(await deleteChat(remoteId))) throw new Error('The chat was not deleted.')
    },
    async fetch(threadId) {
      const thread = await loadVaultChatMetadata(vaultPath, threadId)
      if (!thread) {
        if (isPoutineId(threadId, 'chat')) {
          return {
            remoteId: threadId,
            externalId: threadId,
            status: 'regular',
            title: untitledChatTitle,
          }
        }
        throw new Error('Thread not found')
      }
      return {
        remoteId: thread.remoteId,
        externalId: thread.externalId,
        status: thread.archived ? 'archived' : 'regular',
        title: thread.title,
      }
    },
    async generateTitle(remoteId, messages) {
      const title = threadTitleFromMessages(messages)
      // A derived title: never marks the chat as renamed by the user, never replaces their title.
      try {
        await setVaultChatGeneratedTitle(vaultPath, remoteId, title)
      } catch (error) {
        recordRuntimeBreadcrumb({
          category: 'chat',
          event: 'generated_title_error',
          details: { chatId: remoteId, error: errorMessage(error) },
        })
      }
      return createAssistantStream((controller) => {
        controller.appendText(title)
      })
    },
  }
}

/**
 * The assistant-ui runtime (thread list + local runtime), in the lazy chat chunk. The eager
 * `AssistantRuntimeBoundary` renders this once and provides the published client to the whole
 * app through its own `AuiProvider`, so the app tree never remounts when the chunk arrives.
 * Equivalent to the `AssistantRuntimeProvider` this replaced (same client, same runtime render
 * component); its shell-level thread viewport store is dropped because nothing reads it outside
 * a `ThreadPrimitive.Viewport`, which creates its own.
 */
export const AssistantRuntimeHost = memo(function AssistantRuntimeHost({ adapter, vaultPath, preferredNewChatId, rememberPrompt, onClient }: AssistantRuntimeHostProps) {
  const clientRef = useRef<AssistantUiClient | null>(null)
  // Read through a ref: a new store (a vault switch) must not recreate the thread runtimes.
  const attachmentStore = useChatSourceStore()
  const attachmentStoreRef = useRef(attachmentStore)
  useLayoutEffect(() => { attachmentStoreRef.current = attachmentStore }, [attachmentStore])
  const feedback = useMemo<FeedbackAdapter>(() => ({
    submit() {
      // Feedback is persisted into the local thread repository by ThreadMessage.
    },
  }), [])
  const historyAdapter = useMemo<ChatModelAdapter>(() => ({
    run(options) {
      const prompt = latestUserPromptFromRun(options.messages)
      rememberPrompt(prompt)
      return adapter.run(options)
    },
  }), [adapter, rememberPrompt])
  const runtimeHook = useCallback(function RuntimeHook() {
    // One adapter per thread: a sent file is stored as a source linked to this thread's chat.
    const aui = useAui()
    const attachments = useMemo(() => new ChatAttachmentAdapter(
      () => clientRef.current?.thread().composer().getState().attachments.length ?? 0,
      {
        chatId: async () => (await aui.threadListItem().initialize()).remoteId,
        store: (file, name, chatId) => {
          const store = attachmentStoreRef.current
          if (!store) throw new Error(`“${name}” can't be sent: no vault is open.`)
          return store.store(file, name, chatId)
        },
      },
    ), [aui])
    // A stale screen of another device's chat spends nothing: the file is read as it is now, before the model is called.
    const guardedAdapter: ChatModelAdapter = {
      async *run(options) {
        const remoteId = aui.threadListItem().getState().remoteId
        const metadata = remoteId ? await loadVaultChatMetadata(vaultPath, remoteId) : null
        const lockedTo = metadata ? chatLockReason(metadata) : null
        if (lockedTo !== null) throw new ChatLockedError(lockedTo)
        const result = historyAdapter.run(options)
        if (Symbol.asyncIterator in result) yield* result
        else yield await result
      },
    }
    return useLocalRuntime(guardedAdapter, { adapters: { attachments, feedback } })
  }, [feedback, historyAdapter, vaultPath])
  // Read at thread creation: a focus change must not recreate the thread list adapter (and
  // with it the thread runtimes) while a run is streaming into one of them.
  const preferredNewChatIdRef = useRef(preferredNewChatId)
  useLayoutEffect(() => { preferredNewChatIdRef.current = preferredNewChatId }, [preferredNewChatId])
  const getPreferredNewChatId = useCallback(() => preferredNewChatIdRef.current, [])
  const chatDelete = useChatDelete()
  const chatDeleteRef = useRef(chatDelete)
  useLayoutEffect(() => { chatDeleteRef.current = chatDelete }, [chatDelete])
  const deleteChat = useCallback(async (remoteId: string) => {
    const owner = chatDeleteRef.current
    if (!owner) throw new Error('Deleting a chat is unavailable here.')
    return owner.deleteChat(remoteId)
  }, [])
  const threadListAdapter = useMemo(() => createBrowserThreadListAdapter(vaultPath, deleteChat, getPreferredNewChatId), [deleteChat, getPreferredNewChatId, vaultPath])
  const runtime = useRemoteThreadListRuntime({
    runtimeHook,
    adapter: threadListAdapter,
    allowNesting: true,
  })
  const client = useAui({ threads: RuntimeAdapter(runtime) }, { parent: null })
  useLayoutEffect(() => {
    clientRef.current = client
    onClient(client)
  }, [client, onClient])
  // The runtime's own render component (the thread runtimes), stable per runtime instance —
  // rendered exactly as AssistantProviderBase does.
  const renderComponent = useMemo(() => getRenderComponent(runtime), [runtime])
  return <AuiProvider value={client}>{renderComponent ? createElement(renderComponent) : null}</AuiProvider>
})
