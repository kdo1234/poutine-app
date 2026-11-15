import { type ReactNode } from 'react'
import type { WorkspacePanel } from '../../app/types'
import { ActiveChatPanel, type ActiveChatPanelDeps } from '../ActiveChatPanel'

export interface ChatPanelDeps {
  activeChatPanelDeps: ActiveChatPanelDeps
}

export function ChatPanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'chat' }>; deps: ChatPanelDeps }): ReactNode {
  return <ActiveChatPanel chatId={panel.chatId} deps={deps.activeChatPanelDeps} />
}
