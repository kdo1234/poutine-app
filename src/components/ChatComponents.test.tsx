import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChatComposer, ChatComposerQueue, ChatReferenceLink, QueuedPromptRow } from './ChatComponents'

describe('ChatReferenceLink', () => {
  it('uses the shared object reference display and preserves the accessible label', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    render(<ChatReferenceLink id="task_12345678" label="Call Maya" onOpen={onOpen} />)

    await user.click(screen.getByRole('button', { name: 'Call Maya' }))

    expect(screen.getByRole('button', { name: 'Call Maya' })).toHaveClass('chat-message-reference-link')
    expect(screen.getByRole('button', { name: 'Call Maya' })).toHaveClass('schema-reference-display')
    expect(screen.getByRole('button', { name: 'Call Maya' }).querySelector('svg')).toBeInTheDocument()
    expect(onOpen).toHaveBeenCalledWith('task_12345678', 'new-group')
  })

  it('uses the chat icon while keeping the resolved chat name visible', () => {
    render(<ChatReferenceLink id="chat_260525_090000_0a0a" label="Planning chat" />)

    expect(screen.getByText('Planning chat')).toBeInTheDocument()
    expect(screen.queryByText('chat_260525_090000_0a0a')).not.toBeInTheDocument()
    expect(screen.getByText('Planning chat').closest('.schema-reference-display')?.querySelector('svg')).toBeInTheDocument()
  })
})

describe('QueuedPromptRow', () => {
  it('preserves queue row controls and labels', async () => {
    const user = userEvent.setup()
    const onEdit = vi.fn()
    render(
      <ChatComposer>
        <ChatComposerQueue>
          <QueuedPromptRow
            id="queued_prompt_2"
            index={1}
            dragging
            dropTarget="before"
            canPromote
            onDragStart={() => undefined}
            onDragEnd={() => undefined}
            onDragOver={() => undefined}
            onDrop={() => undefined}
            onPromote={() => undefined}
            onMoveToComposer={() => undefined}
            onEdit={onEdit}
            onDelete={() => undefined}
          >
            <button type="button">Queued text</button>
          </QueuedPromptRow>
        </ChatComposerQueue>
      </ChatComposer>,
    )

    expect(screen.getByLabelText('Queued prompts')).toHaveClass('prompt-queue')
    expect(screen.getByText('Queued text').closest('.prompt-queue-item')).toHaveAttribute('data-dragging', 'true')
    expect(screen.getByText('Queued text').closest('.prompt-queue-item')).toHaveAttribute('data-drop-target', 'before')
    expect(screen.getByRole('button', { name: 'Drag queued prompt 2' })).toHaveClass('prompt-queue-drag-handle')
    expect(screen.getByRole('button', { name: 'Move queued prompt 2 to top' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit queued prompt 2' }))
    expect(onEdit).toHaveBeenCalledTimes(1)
  })
})
