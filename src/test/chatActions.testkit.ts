import { vi } from 'vitest'
import { createActionRegistry, type ActionRegistry } from '../app/actions/actionRegistry'
import { registerChatActions, registerChatCreateActions } from '../app/actions/chatActions'

/** The `chat.*` ids bound to spies on `actions` (a new registry when none is given): tests assert the id a caller runs, not a function prop. */
export function chatActionSpies(actions: ActionRegistry = createActionRegistry({ notify: vi.fn() })) {
  const open = vi.fn()
  const openAtMessage = vi.fn()
  const noteSelectionMenu = vi.fn()
  const openWithContext = vi.fn()
  const createTasksFromSuggestions = vi.fn()
  const createNoteFromMessage = vi.fn()
  const createTaskFromMessage = vi.fn()
  const createTaskWithNoteFromMessage = vi.fn()
  registerChatActions(actions, { open, openAtMessage, noteSelectionMenu, openWithContext })
  registerChatCreateActions(actions, { createTasksFromSuggestions, createNoteFromMessage, createTaskFromMessage, createTaskWithNoteFromMessage })
  return { navActions: actions, open, openAtMessage, noteSelectionMenu, openWithContext, createTasksFromSuggestions, createNoteFromMessage, createTaskFromMessage, createTaskWithNoteFromMessage }
}
