import { useAuiState } from '@assistant-ui/react'
import { useEffect, useMemo, useState } from 'react'
import {
  chatListChangedDetail,
  chatListChangedEvent,
  loadVaultChatMetadata,
} from '../services/chatVault'
import { useAssistantRuntimeContext } from './assistantChatRuntimeHooks'
import { poutineRuntimeLogger } from '../services/logger'
import { decodeJsonOrThrow, isArrayOf, isString } from '../domain/jsonDecode'
import { untitledChatTitle } from '../domain/chatSearch'

const isStringPair = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && isString(value[0]) && isString(value[1])

/** The chat's live title from the assistant-ui thread store — the single source of truth for the
 *  tab title (desktop) and the phone navbar. Empty string when there is no chat / no title yet. */
function useChatThreadTitle(chatId?: string): string {
  return useAuiState((state) => {
    if (!chatId) return ''
    const thread = state.threads?.threadItems.find((item) => item.remoteId === chatId || item.id === chatId)
    return thread?.title ?? ''
  })
}

export function isPlaceholderChatTitle(title: string | undefined): boolean {
  const normalized = title?.trim().toLowerCase()
  return !normalized || normalized === 'conversation' || normalized === 'new chat' || normalized === 'chat'
}

function useChatMetadataTitle(chatId?: string): string {
  const { vaultPath } = useAssistantRuntimeContext()
  const [metadataTitle, setMetadataTitle] = useState('')

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      if (!chatId || !vaultPath) {
        if (!cancelled) setMetadataTitle('')
        return
      }
      // A title is display only: an unreadable chat file (READ-2 throws) shows no saved title.
      const metadata = await loadVaultChatMetadata(vaultPath, chatId).catch((error: unknown) => {
        poutineRuntimeLogger.exception('chat_title.metadata_read_failed', error, { chatId })
        return null
      })
      if (!cancelled) setMetadataTitle(metadata?.title?.trim() ?? '')
    }
    void refresh()
    const onChatListChanged = (event: Event) => {
      const detail = chatListChangedDetail(event)
      if (detail.remoteId && detail.remoteId !== chatId) return
      void refresh()
    }
    window.addEventListener(chatListChangedEvent, onChatListChanged)
    return () => {
      cancelled = true
      window.removeEventListener(chatListChangedEvent, onChatListChanged)
    }
  }, [chatId, vaultPath])

  return metadataTitle
}

export function useChatDisplayTitle(chatId?: string): string {
  return chatDisplayTitle(useChatThreadTitle(chatId), useChatMetadataTitle(chatId))
}

/** A chat's title: its live thread title, else (still a placeholder) its saved metadata title. */
export function chatDisplayTitle(threadTitle: string, metadataTitle: string | undefined): string {
  return isPlaceholderChatTitle(threadTitle) && metadataTitle ? metadataTitle : threadTitle
}

/** The live thread-store titles by chat id (remote id, else local id), for lists of chats. */
export function useChatThreadTitles(): ReadonlyMap<string, string> {
  const serialized = useAuiState((state) => JSON.stringify(
    (state.threads?.threadItems ?? []).map((item) => [item.remoteId ?? item.id, item.title ?? '']),
  ))
  return useMemo(() => new Map(decodeJsonOrThrow(serialized, isArrayOf(isStringPair))), [serialized])
}

/** Format a raw thread-store title into the display text used by the chat tab / navbar (an untitled chat shows
 *  the untitled title). Shared so the tab and navbar never diverge. */
export function chatTabTitleText(rawThreadTitle: string): string {
  return rawThreadTitle.trim() || untitledChatTitle
}
