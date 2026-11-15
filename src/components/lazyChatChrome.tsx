import { MessageSquare } from 'lucide-react'
import { Suspense, type ReactNode } from 'react'
import type { ChatListPanelProps } from './ChatListPanel'
import { ProgressIndicator } from './FormAtoms'
import { useAssistantRuntimeReady } from './assistantRuntimeReady'
import { untitledChatTitle } from '../domain/chatSearch'
import { TabTitle, TabIcon, NavTitle, ChatList } from './lazyChatChromePreload'

/**
 * Chat chrome that reads the assistant-ui runtime, for the always-loaded shell (tab strip,
 * iPhone nav title, chats list). The runtime is a lazy chunk (AssistantRuntimeBoundary), so
 * these render a plain fallback until it is ready and then the real component.
 */
function WhenRuntimeReady({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return useAssistantRuntimeReady() ? <Suspense fallback={fallback}>{children}</Suspense> : <>{fallback}</>
}

export function AssistantChatTabTitle({ chatId }: { chatId?: string }) {
  const fallback = untitledChatTitle
  return <WhenRuntimeReady fallback={fallback}><TabTitle chatId={chatId} /></WhenRuntimeReady>
}

export function AssistantChatTabIcon({ size = 14 }: { size?: number }) {
  return <WhenRuntimeReady fallback={<MessageSquare size={size} />}><TabIcon size={size} /></WhenRuntimeReady>
}

export function PhoneChatNavTitle(props: { chatId: string; systemImage?: string }) {
  return <WhenRuntimeReady fallback={null}><NavTitle {...props} /></WhenRuntimeReady>
}

export function ChatListPanel(props: ChatListPanelProps) {
  const fallback = <ProgressIndicator label="Loading chats…" className="lazy-panel-placeholder" />
  return <WhenRuntimeReady fallback={fallback}><ChatList {...props} /></WhenRuntimeReady>
}
