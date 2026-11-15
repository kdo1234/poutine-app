import type { NoteRecord, ObjectKind, TranscriptTaskSuggestion } from '../../domain/types'
import type { ChatMessageClip } from '../chatMessageClip'
import type { WorkspaceOpenMode } from '../types'
import { type ActionRegistry, type ActionTarget, actionNotApplicable } from './actionRegistry'

/** What a chat open names: an existing chat, or none for a new one; the pane mode comes with it. */
interface ChatOpenArgs {
  chatId?: string
  mode?: WorkspaceOpenMode
}

/** A chat context request: the object (or chat or day) the chat is about, and the chat to put it in. */
export interface ChatContextArgs {
  kind: ObjectKind | 'chat' | 'day'
  id: string
  chatId?: string
  contextText?: string
}

export interface ChatActionHandlers {
  /** `chat.open`: opens a chat panel (a new chat when no id is named). */
  open: (chatId?: string, mode?: WorkspaceOpenMode) => void
  /** `chat.open-message`: opens the chat and scrolls to one message. */
  openAtMessage: (chatId: string, messageId: string) => void
  /** `chat.note-selection-menu`: the chat menu for text selected in the target note. */
  noteSelectionMenu: (note: NoteRecord, text: string, rect: DOMRect) => void
  /** `chat.open-with-context`: puts an object's context into a chat and opens it. */
  openWithContext: (kind: ObjectKind | 'chat' | 'day', id: string, chatId?: string, contextText?: string) => void
}

export interface ChatCreateHandlers {
  /** `chat.create-tasks-from-suggestions`: creates the tasks a chat suggested. */
  createTasksFromSuggestions: (suggestions: TranscriptTaskSuggestion[]) => void | Promise<void>
  /** `chat.create-note-from-message`, `chat.create-task-from-message`, `chat.create-task-with-note-from-message`: create from one chat message clip. */
  createNoteFromMessage: (clip: ChatMessageClip) => void | Promise<void>
  createTaskFromMessage: (clip: ChatMessageClip) => void | Promise<void>
  createTaskWithNoteFromMessage: (clip: ChatMessageClip) => void | Promise<void>
}

const noTarget: ActionTarget = { kind: 'none' }

/** Registers the one owner of every `chat.*` id (UI-2). Each acts on the chat or note its call names (APP-2). */
export function registerChatActions(actions: ActionRegistry, handlers: ChatActionHandlers): void {
  actions.register('chat.open', (_target, args) => {
    const { chatId, mode } = (args ?? {}) as ChatOpenArgs
    handlers.open(chatId, mode)
  })
  actions.register('chat.open-message', (_target, args) => {
    const { chatId, messageId } = args as { chatId: string; messageId: string }
    handlers.openAtMessage(chatId, messageId)
  })
  actions.register('chat.note-selection-menu', (target, args) => {
    if (target.kind !== 'object') return actionNotApplicable
    const { note, text, rect } = args as { note: NoteRecord; text: string; rect: DOMRect }
    handlers.noteSelectionMenu(note, text, rect)
  })
  actions.register('chat.open-with-context', (_target, args) => {
    const { kind, id, chatId, contextText } = args as ChatContextArgs
    handlers.openWithContext(kind, id, chatId, contextText)
  })
}

/** Registers the one owner of every `chat.create-*` id (UI-2): the chat's creates act on the clip or suggestions the call names. */
export function registerChatCreateActions(actions: ActionRegistry, handlers: ChatCreateHandlers): void {
  actions.register('chat.create-tasks-from-suggestions', async (_target, args) => { await handlers.createTasksFromSuggestions((args as { suggestions: TranscriptTaskSuggestion[] }).suggestions) })
  actions.register('chat.create-note-from-message', async (_target, args) => { await handlers.createNoteFromMessage((args as { clip: ChatMessageClip }).clip) })
  actions.register('chat.create-task-from-message', async (_target, args) => { await handlers.createTaskFromMessage((args as { clip: ChatMessageClip }).clip) })
  actions.register('chat.create-task-with-note-from-message', async (_target, args) => { await handlers.createTaskWithNoteFromMessage((args as { clip: ChatMessageClip }).clip) })
}

/** Creates the tasks a chat suggested through `chat.create-tasks-from-suggestions`. */
export function createTasksFromChatSuggestionsAction(actions: ActionRegistry, suggestions: TranscriptTaskSuggestion[]): void {
  void actions.run('chat.create-tasks-from-suggestions', noTarget, { suggestions })
}

/** Creates from one chat message through the `chat.create-*-from-message` id for `what`. */
export function createFromChatMessageAction(actions: ActionRegistry, what: 'note' | 'task' | 'task-with-note', clip: ChatMessageClip): void {
  const id = what === 'note' ? 'chat.create-note-from-message' : what === 'task' ? 'chat.create-task-from-message' : 'chat.create-task-with-note-from-message'
  void actions.run(id, noTarget, { clip })
}

/** Opens a chat panel (a new chat when `chatId` is absent) through `chat.open`. A failure notifies once (UI-4). */
export function openChatAction(actions: ActionRegistry, chatId?: string, mode?: WorkspaceOpenMode): void {
  const args: ChatOpenArgs = { ...(chatId ? { chatId } : {}), ...(mode ? { mode } : {}) }
  void actions.run('chat.open', noTarget, args)
}

/** Opens a chat at one message through `chat.open-message`. */
export function openChatAtMessageAction(actions: ActionRegistry, chatId: string, messageId: string): void {
  void actions.run('chat.open-message', noTarget, { chatId, messageId })
}

/** Opens the chat menu for a selection in a note through `chat.note-selection-menu`. */
export function openNoteSelectionChatMenuAction(actions: ActionRegistry, note: NoteRecord, text: string, rect: DOMRect): void {
  void actions.run('chat.note-selection-menu', { kind: 'object', objectId: note.id, vaultId: '', objectKind: 'note' }, { note, text, rect })
}

/** Opens a chat carrying an object's context through `chat.open-with-context`. */
export function openChatWithContextAction(actions: ActionRegistry, args: ChatContextArgs): void {
  void actions.run('chat.open-with-context', noTarget, args)
}
