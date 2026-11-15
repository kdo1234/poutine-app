import type { Dispatch, SetStateAction } from 'react'
import type { ObjectKind } from '../domain/types'
import type { ObjectChatMenuState, ObjectContextMenuState, WorkspaceTabContextMenu } from './types'
import { untitledChatTitle } from '../domain/chatSearch'

export interface OpenObjectChatMenuContext {
  vaultPath: string
  /** The most recent chats to offer, newest first (a bounded read-model query, READ-1). */
  recentChats: (limit: number) => Promise<Array<{ remoteId: string; title: string }>>
  objectChatTargetLabel: (kind: ObjectKind | 'chat' | 'day', id: string, fallback: string) => string
  setObjectContextMenu: Dispatch<SetStateAction<ObjectContextMenuState | null>>
  setWorkspaceTabContextMenu: Dispatch<SetStateAction<WorkspaceTabContextMenu | null>>
  setObjectChatMenu: Dispatch<SetStateAction<ObjectChatMenuState | null>>
}

export async function openObjectChatMenuAtWith(
  ctx: OpenObjectChatMenuContext,
  kind: ObjectKind | 'chat' | 'day',
  id: string,
  title: string,
  x: number,
  y: number,
  ownerPanelId: string,
  contextText = '',
) {
  const nextMenu: ObjectChatMenuState = {
    ownerPanelId,
    kind,
    id,
    title: ctx.objectChatTargetLabel(kind, id, title),
    ...(contextText.trim() ? { contextText: contextText.trim() } : {}),
    x,
    y,
    chats: [],
    loading: true,
  }
  ctx.setObjectContextMenu(null)
  ctx.setWorkspaceTabContextMenu(null)
  ctx.setObjectChatMenu(nextMenu)
  try {
    const chats = (await ctx.recentChats(2)).map((chat) => ({
      remoteId: chat.remoteId,
      title: chat.title || untitledChatTitle,
    }))
    ctx.setObjectChatMenu((current) => current && current.kind === kind && current.id === id
      ? { ...current, chats, loading: false }
      : current)
  } catch {
    ctx.setObjectChatMenu((current) => current && current.kind === kind && current.id === id
      ? { ...current, loading: false }
      : current)
  }
}
