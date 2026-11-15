import type { Dispatch, MouseEvent, SetStateAction } from 'react'
import { formatLocalDate } from '../domain/dateDisplay'
import { chatLabelFor } from './kindBehaviors'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { chatContextForObject, nextChatId } from '../services/chatVault'
import { openObjectChatMenuAtWith } from './chatMenuActions'
import type { ModelConfig, NoteRecord, ObjectKind } from '../domain/types'
import type { RecordsById } from '../domain/workspaceObjects'
import { chatSearchRowById, queryChatReadModelRows } from './chatReadModelRows'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import type { ObjectChatMenuState, ObjectContextMenuState, WorkspaceTabContextMenu } from './types'
import { ownerPanelIdFromEventTarget } from './panelOwnership'
import { objectDisplayTitleForKind } from '../domain/objectCreation'
import { newNoteTitle, noteDisplayTitle } from '../domain/references'
import { requestFrame } from '../platform/animationFrame'

void uiHooks

export interface ObjectChatActionsDeps {
  vaultPath: string
  /** The primary vault's reader: a chat target's title is looked up through it when the menu opens. */
  readModel: ReadModelReader
  byId: RecordsById
  setObjectContextMenu: Dispatch<SetStateAction<ObjectContextMenuState | null>>
  setWorkspaceTabContextMenu: Dispatch<SetStateAction<WorkspaceTabContextMenu | null>>
  setObjectChatMenu: Dispatch<SetStateAction<ObjectChatMenuState | null>>
  chatModel: ModelConfig
  restoreChatContextForChat: (chatId: string, state: ReturnType<typeof chatContextForObject>) => void
  openChatPanelInNewGroup: (chatId?: string) => void
}

export interface ObjectChatActions {
  /** The chat menu's title for a target: loaded objects answer at once, a chat's title through the read model. */
  objectChatTargetLabel: (kind: ObjectKind | 'chat' | 'day', id: string, fallback: string) => Promise<string>
  openObjectChatMenuAt: (kind: ObjectKind | 'chat' | 'day', id: string, title: string, x: number, y: number, contextText?: string, ownerPanelId?: string) => Promise<void>
  openObjectChatMenu: (event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) => Promise<void>
  openNoteSelectionChatMenu: (note: NoteRecord, text: string, rect: DOMRect) => void
  openChatWithObjectContext: (kind: ObjectKind | 'chat' | 'day', id: string, chatId?: string, contextText?: string) => void
}

export function makeObjectChatActions(deps: ObjectChatActionsDeps): ObjectChatActions {
  /** Pure over a view (a chat's title is a read-model row): resolved through the client below. */
  function objectChatTargetLabelIn(view: ReadModelView, kind: ObjectKind | 'chat' | 'day', id: string, fallback: string): string {
    if (kind === 'day') return formatLocalDate(id, 'compactWeekdayDate') || fallback || id
    if (kind === 'chat') return chatSearchRowById(view, id)?.title.trim() || fallback || id
    const labeler = chatLabelFor(kind)
    if (labeler) return labeler(id, fallback, deps.byId)
    const record = deps.byId[kind].get(id)
    return record ? objectDisplayTitleForKind(kind, record) : fallback || id
  }

  function objectChatTargetLabel(kind: ObjectKind | 'chat' | 'day', id: string, fallback: string): Promise<string> {
    return resolveReadModelView(deps.readModel, (view) => objectChatTargetLabelIn(view, kind, id, fallback))
  }

  async function openObjectChatMenuAt(kind: ObjectKind | 'chat' | 'day', id: string, title: string, x: number, y: number, contextText = '', ownerPanelId = `${kind}:${id}`) {
    const label = await objectChatTargetLabel(kind, id, title)
    await openObjectChatMenuAtWith({
      vaultPath: deps.vaultPath,
      recentChats: (limit) => resolveReadModelView(deps.readModel, (view) => queryChatReadModelRows(view, { limit }).rows.map((row) => ({ remoteId: row.id, title: row.title }))),
      objectChatTargetLabel: () => label,
      setObjectContextMenu: deps.setObjectContextMenu,
      setWorkspaceTabContextMenu: deps.setWorkspaceTabContextMenu,
      setObjectChatMenu: deps.setObjectChatMenu,
    }, kind, id, title, x, y, ownerPanelId, contextText)
  }

  async function openObjectChatMenu(event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) {
    event.preventDefault()
    event.stopPropagation()
    const bounds = event.currentTarget.getBoundingClientRect()
    await openObjectChatMenuAt(kind, id, title, bounds.left, bounds.bottom + 4, '', ownerPanelIdFromEventTarget(event.currentTarget) ?? `${kind}:${id}`)
  }

  function openNoteSelectionChatMenu(note: NoteRecord, text: string, rect: DOMRect) {
    void openObjectChatMenuAt('note', note.id, noteDisplayTitle(note.body, newNoteTitle), rect.left, rect.bottom + 6, text)
  }

  function openChatWithObjectContext(kind: ObjectKind | 'chat' | 'day', id: string, chatId = nextChatId(), contextText = '') {
    const model = {
      provider: deps.chatModel.provider,
      model: deps.chatModel.model,
      ...(deps.chatModel.baseUrl ? { baseUrl: deps.chatModel.baseUrl } : {}),
    }
    const context = chatContextForObject(kind, id, model, contextText)
    deps.restoreChatContextForChat(chatId, context)
    deps.openChatPanelInNewGroup(chatId)
    requestFrame(() => deps.restoreChatContextForChat(chatId, context))
  }

  return {
    objectChatTargetLabel,
    openObjectChatMenuAt,
    openObjectChatMenu,
    openNoteSelectionChatMenu,
    openChatWithObjectContext,
  }
}
