import { describe, expect, it, vi } from 'vitest'
import type { NoteRecord, TranscriptTaskSuggestion } from '../../domain/types'
import type { ChatMessageClip } from '../chatMessageClip'
import { chatActionSpies } from '../../test/chatActions.testkit'
import { createActionRegistry } from './actionRegistry'
import { createFromChatMessageAction, createTasksFromChatSuggestionsAction, openChatAction, openChatAtMessageAction, openChatWithContextAction, openNoteSelectionChatMenuAction, registerChatActions } from './chatActions'

describe('chat actions', () => {
  it('runs each id on its handler with the named chat, message, note or object', async () => {
    const spies = chatActionSpies()
    openChatAction(spies.navActions)
    openChatAction(spies.navActions, 'chat_a', 'new-group')
    openChatAtMessageAction(spies.navActions, 'chat_a', 'msg_1')
    const rect = {} as DOMRect
    openNoteSelectionChatMenuAction(spies.navActions, { id: 'note_1' } as NoteRecord, 'text', rect)
    openChatWithContextAction(spies.navActions, { kind: 'note', id: 'note_1', chatId: 'chat_b', contextText: 'ctx' })
    await Promise.resolve()
    expect(spies.open.mock.calls).toEqual([[undefined, undefined], ['chat_a', 'new-group']])
    expect(spies.openAtMessage).toHaveBeenCalledWith('chat_a', 'msg_1')
    expect(spies.noteSelectionMenu).toHaveBeenCalledWith({ id: 'note_1' }, 'text', rect)
    expect(spies.openWithContext).toHaveBeenCalledWith('note', 'note_1', 'chat_b', 'ctx')
  })

  it('runs the chat create ids with the clip or suggestions they name', async () => {
    const spies = chatActionSpies()
    const clip = { text: 'hello' } as unknown as ChatMessageClip
    const suggestions = [{ id: 's1' }] as unknown as TranscriptTaskSuggestion[]
    createTasksFromChatSuggestionsAction(spies.navActions, suggestions)
    createFromChatMessageAction(spies.navActions, 'note', clip)
    createFromChatMessageAction(spies.navActions, 'task', clip)
    createFromChatMessageAction(spies.navActions, 'task-with-note', clip)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(spies.createTasksFromSuggestions).toHaveBeenCalledWith(suggestions)
    expect(spies.createNoteFromMessage).toHaveBeenCalledWith(clip)
    expect(spies.createTaskFromMessage).toHaveBeenCalledWith(clip)
    expect(spies.createTaskWithNoteFromMessage).toHaveBeenCalledWith(clip)
  })

  it('notifies once when a handler fails and a second owner throws', async () => {
    const notify = vi.fn()
    const actions = createActionRegistry({ notify })
    const spies = chatActionSpies(actions)
    spies.open.mockImplementation(() => { throw new Error('no panel') })
    openChatAction(actions, 'chat_a')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(() => registerChatActions(actions, spies)).toThrow(/already has an owner/)
  })
})
