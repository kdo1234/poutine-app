import { createContext, useContext } from 'react'
import { createDomainContext } from './createDomainContext'
import type { ChatRuntimeApi } from './ChatRuntimeContextTypes'
import type { ChatDeleteApi } from '../orchestrators/chatDeleteOrchestrator'
import type { ChatSourceStore } from '../orchestrators/chatSourceStore'

export const [ChatRuntimeInnerProvider, ] = createDomainContext<ChatRuntimeApi>('ChatRuntimeProvider')

/** The window's one chat delete (D5). Null outside the app shell: a delete there does nothing. */
export const ChatDeleteContext = createContext<ChatDeleteApi | null>(null)

export function useChatDelete(): ChatDeleteApi | null {
  return useContext(ChatDeleteContext)
}

/** The window's chat attachment store (slice B). Null outside the app shell: a send there refuses its files. */
export const ChatSourceStoreContext = createContext<ChatSourceStore | null>(null)

export function useChatSourceStore(): ChatSourceStore | null {
  return useContext(ChatSourceStoreContext)
}

/** The window's Continue on this device (another device's chat becomes a new chat this one owns). Null outside the app shell. */
export const ChatContinueContext = createContext<((sourceId: string) => Promise<string | null>) | null>(null)

export function useChatContinue(): ((sourceId: string) => Promise<string | null>) | null {
  return useContext(ChatContinueContext)
}
