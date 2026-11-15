import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatLinkedObjectsDrawer, ChatLinkedObjectsForMessage, ChatLinkedObjectsSummary, ChatLinkedObjectsToggle, chatLinkedObjectEditInlineEvent } from './ChatLinkedObjects'
import { CLOSED_LINKED_OBJECT_EDITOR, linkedObjectEditorReducer, type LinkedObjectEditorState } from './linkedObjectEditorReducer'
import type { ChatLinkedObjectItem } from '../app/chatLinkedObjects'
import { DeviceClassContext } from '../app/deviceClassContext'
import { motionExitDurationMs } from './motionHooks'

const items: ChatLinkedObjectItem[] = [
  { kind: 'note', id: 'note_one', title: 'Source note', editableText: 'Original note body', source: 'message', sourceMessageId: 'msg_a', subtitle: 'Note' },
  { kind: 'task', id: 'task_one', title: 'Source task', editableText: 'Original task name', source: 'message', sourceMessageId: 'msg_a', sourceNoteId: 'note_one', subtitle: 'Task' },
]

const drawerModel = {
  byMessageId: { msg_a: items },
  contextItems: [{ kind: 'project' as const, id: 'project_one', title: 'Alpha', source: 'context' as const, subtitle: 'Project' }],
  totalCount: 3,
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ChatLinkedObjects', () => {
  it('renders the toggle count and selected state', async () => {
    const onToggle = vi.fn()
    const user = userEvent.setup()
    render(<ChatLinkedObjectsToggle count={2} pressed={true} onToggle={onToggle} />)

    const toggle = screen.getByRole('button', { name: 'Hide 2 linked objects' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveClass('linked-object-toggle', 'chat-linked-objects-toggle')
    expect(toggle).toHaveTextContent('2')
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('hides the toggle when there are no linked objects and labels the closed state with the count', () => {
    const { rerender } = render(<ChatLinkedObjectsToggle count={0} pressed={false} onToggle={() => undefined} />)

    expect(screen.queryByRole('button', { name: /linked objects/i })).not.toBeInTheDocument()

    rerender(<ChatLinkedObjectsToggle count={3} pressed={false} onToggle={() => undefined} />)

    const toggle = screen.getByRole('button', { name: 'Show 3 linked objects' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveTextContent('3')
  })

  it('renders message-linked chips and opens clicked objects', async () => {
    const onOpenObject = vi.fn()
    const user = userEvent.setup()
    render(<ChatLinkedObjectsForMessage items={items} onOpenObject={onOpenObject} />)

    const rail = screen.getByRole('complementary', { name: /linked objects for message/i })
    expect(within(rail).getByRole('button', { name: /source note/i })).toBeInTheDocument()
    expect(within(rail).getByRole('button', { name: /source note/i })).toHaveClass('chat-linked-object-chip')
    await user.click(within(rail).getByRole('button', { name: /source task/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
  })

  it('renders chat linked objects by resolved title instead of raw id text', () => {
    render(
      <ChatLinkedObjectsForMessage
        items={[{ kind: 'chat', id: 'chat_260525_090000_0a0a', title: 'Planning chat', source: 'context', subtitle: 'Chat' }]}
        onOpenObject={() => undefined}
      />,
    )

    expect(screen.getByRole('button', { name: /planning chat/i })).toHaveClass('chat-linked-object-chip')
    expect(screen.queryByText('chat_260525_090000_0a0a')).not.toBeInTheDocument()
  })

  it('edits message-linked note and task text inline', async () => {
    const user = userEvent.setup()
    const onUpdateText = vi.fn()
    render(<ChatLinkedObjectsForMessage items={items} onOpenObject={() => undefined} onUpdateText={onUpdateText} />)

    const edit = screen.getByRole('button', { name: 'Edit Source task' })
    // Drawn at the end of its own row (hover-actions.css), not under it over the next one.
    expect(edit).toHaveClass('hover-action-layer', 'hover-action-inline')
    expect(edit.closest('.chat-linked-object-editable-row')?.getAttribute('style')).toBeNull()
    await user.click(edit)
    const editor = screen.getByRole('textbox', { name: 'Edit Source task' })
    await user.clear(editor)
    await user.type(editor, 'Updated task name')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(onUpdateText).toHaveBeenCalledWith(expect.objectContaining({ kind: 'task', id: 'task_one' }), 'Updated task name')
  })

  it('opens inline editing from the chat-linked edit event on mac and ipad', () => {
    render(
      <DeviceClassContext.Provider value="ipad">
        <ChatLinkedObjectsForMessage items={items} onOpenObject={() => undefined} onUpdateText={() => undefined} />
      </DeviceClassContext.Provider>,
    )

    act(() => {
      window.dispatchEvent(new CustomEvent(chatLinkedObjectEditInlineEvent, { detail: { kind: 'note', id: 'note_one', sourceMessageId: 'msg_a' } }))
    })

    expect(screen.getByRole('textbox', { name: 'Edit Source note' })).toBeInTheDocument()
  })

  it('does not render inline edit controls on iphone', () => {
    render(
      <DeviceClassContext.Provider value="iphone">
        <ChatLinkedObjectsForMessage items={items} onOpenObject={() => undefined} onUpdateText={() => undefined} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.queryByRole('button', { name: 'Edit Source task' })).not.toBeInTheDocument()
    act(() => {
      window.dispatchEvent(new CustomEvent(chatLinkedObjectEditInlineEvent, { detail: { kind: 'task', id: 'task_one', sourceMessageId: 'msg_a' } }))
    })
    expect(screen.queryByRole('textbox', { name: 'Edit Source task' })).not.toBeInTheDocument()
  })

  it('renders context summary separately', async () => {
    const onOpenObject = vi.fn()
    const user = userEvent.setup()
    render(<ChatLinkedObjectsSummary items={[{ kind: 'project', id: 'project_one', title: 'Alpha', source: 'context', subtitle: 'Project' }]} onOpenObject={onOpenObject} />)

    const summary = screen.getByRole('region', { name: /chat linked objects/i })
    expect(within(summary).queryByText('Project')).not.toBeInTheDocument()
    await user.click(within(summary).getByRole('button', { name: /alpha/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'project', id: 'project_one', mode: 'new-group' })
  })

  it('renders chat and message links in a closeable drawer', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onOpenObject = vi.fn()
    render(
      <ChatLinkedObjectsDrawer
        model={drawerModel}
        onClose={onClose}
        onOpenObject={onOpenObject}
      />,
    )

    const drawer = screen.getByRole('complementary', { name: /chat linked objects drawer/i })
    expect(within(drawer).getByText('Linked objects')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /alpha/i })).toBeInTheDocument()
    await user.click(within(drawer).getByRole('button', { name: /source task/i }))
    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
    vi.useFakeTimers()
    fireEvent.click(within(drawer).getByRole('button', { name: /close linked objects/i }))
    expect(drawer).toHaveAttribute('data-motion-state', 'exiting')
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(motionExitDurationMs)
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('swipe-closes the chat linked objects drawer after the local exit delay', async () => {
    const onClose = vi.fn()
    render(<ChatLinkedObjectsDrawer model={drawerModel} onClose={onClose} onOpenObject={() => undefined} />)
    const drawer = screen.getByRole('complementary', { name: /chat linked objects drawer/i })

    fireEvent.mouseDown(drawer, { clientX: 120, clientY: 80 })
    fireEvent.mouseMove(drawer, { clientX: 210, clientY: 84 })
    await waitFor(() => expect(drawer).toHaveAttribute('data-dragging', 'true'))
    expect(drawer).toHaveStyle({ '--chat-linked-drawer-dismiss-offset': '90px' })
    fireEvent.mouseUp(drawer, { clientX: 210, clientY: 84 })

    expect(drawer).toHaveAttribute('data-motion-state', 'exiting')
    expect(drawer).toHaveStyle({ '--chat-linked-drawer-dismiss-offset': '90px' })
    expect(onClose).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('keeps the chat linked objects drawer open for short or mostly vertical gestures', () => {
    const onClose = vi.fn()
    render(<ChatLinkedObjectsDrawer model={drawerModel} onClose={onClose} onOpenObject={() => undefined} />)
    const drawer = screen.getByRole('complementary', { name: /chat linked objects drawer/i })

    fireEvent.mouseDown(drawer, { clientX: 120, clientY: 80 })
    fireEvent.mouseMove(drawer, { clientX: 170, clientY: 84 })
    fireEvent.mouseUp(drawer, { clientX: 170, clientY: 84 })
    fireEvent.mouseDown(drawer, { clientX: 120, clientY: 80 })
    fireEvent.mouseMove(drawer, { clientX: 160, clientY: 150 })
    fireEvent.mouseUp(drawer, { clientX: 160, clientY: 150 })

    expect(onClose).not.toHaveBeenCalled()
    expect(drawer).toHaveAttribute('data-motion-state', 'entered')
    expect(drawer).not.toHaveAttribute('data-dragging')
  })

  it('does not implicitly close the chat linked objects drawer when opening an object', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onOpenObject = vi.fn()
    render(<ChatLinkedObjectsDrawer model={drawerModel} onClose={onClose} onOpenObject={onOpenObject} />)
    const drawer = screen.getByRole('complementary', { name: /chat linked objects drawer/i })

    await user.click(within(drawer).getByRole('button', { name: /alpha/i }))

    expect(onOpenObject).toHaveBeenCalledWith({ kind: 'project', id: 'project_one', mode: 'new-group' })
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('linkedObjectEditorReducer', () => {
  const editing: LinkedObjectEditorState = { kind: 'editing', draft: 'a', error: '' }
  const saving: LinkedObjectEditorState = { kind: 'saving', draft: 'a' }
  it.each([
    ['open from closed', CLOSED_LINKED_OBJECT_EDITOR, { type: 'open', text: 'x' }, { kind: 'editing', draft: 'x', error: '' }],
    ['open clears a failure', { kind: 'editing', draft: 'a', error: 'bad' }, { type: 'open', text: 'x' }, { kind: 'editing', draft: 'x', error: '' }],
    ['draft while editing', editing, { type: 'draft', text: 'b' }, { kind: 'editing', draft: 'b', error: '' }],
    ['draft while saving is ignored', saving, { type: 'draft', text: 'b' }, saving],
    ['save starts', editing, { type: 'saveStarted' }, saving],
    ['saved closes', saving, { type: 'saved' }, CLOSED_LINKED_OBJECT_EDITOR],
    ['failed returns to editing with the text', saving, { type: 'saveFailed', message: 'no' }, { kind: 'editing', draft: 'a', error: 'no' }],
    ['cancel while saving closes', saving, { type: 'cancel' }, CLOSED_LINKED_OBJECT_EDITOR],
    ['a late save after cancel and reopen is ignored', editing, { type: 'saved' }, editing],
    ['a late save after cancel is ignored', CLOSED_LINKED_OBJECT_EDITOR, { type: 'saved' }, CLOSED_LINKED_OBJECT_EDITOR],
    ['a late failure after cancel is ignored', CLOSED_LINKED_OBJECT_EDITOR, { type: 'saveFailed', message: 'no' }, CLOSED_LINKED_OBJECT_EDITOR],
  ] as const)('%s', (_name, state, event, expected) => {
    expect(linkedObjectEditorReducer(state as LinkedObjectEditorState, event)).toEqual(expected)
  })
})
