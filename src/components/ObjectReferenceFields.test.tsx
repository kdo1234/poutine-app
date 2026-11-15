import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SourceChatReferenceDisplay } from './ObjectReferenceFields'

describe('SourceChatReferenceDisplay', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('does not render without a source chat value', () => {
    render(
      <SourceChatReferenceDisplay
        onOpenChat={() => undefined}
        onOpenChatMessage={() => undefined}
      />,
    )

    expect(screen.queryByText('From chat')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('resolves a raw source chat id from chat metadata', async () => {
    const user = userEvent.setup()
    const onOpenChat = vi.fn()
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listChatFiles: vi.fn(async () => [{ path: '/vault/chat/chat_260614_120000_0a0a.json', updatedAt: '2026-06-14T12:00:00.000Z' }]),
        readFile: vi.fn(async () => JSON.stringify({
          format: 'poutine.chat.v1',
          id: 'chat_260614_120000_0a0a',
          title: 'Design review chat',
          createdAt: '2026-06-14T12:00:00.000Z',
          updatedAt: '2026-06-14T12:00:00.000Z',
          messages: [],
        })),
      },
    })
    render(
      <SourceChatReferenceDisplay
        chatId="chat_260614_120000_0a0a"
        title="chat_260614_120000_0a0a"
        vaultPath="/vault"
        onOpenChat={onOpenChat}
        onOpenChatMessage={() => undefined}
      />,
    )

    await waitFor(() => expect(screen.getByRole('button', { name: 'Open chat Design review chat' })).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Open chat Design review chat' }))

    expect(screen.getByRole('button', { name: 'Open chat Design review chat' })).toHaveClass('field-control', 'source-chat-reference-control')
    expect(screen.getByText('Design review chat')).toBeInTheDocument()
    expect(screen.queryByText('chat_260614_120000_0a0a')).not.toBeInTheDocument()
    expect(onOpenChat).toHaveBeenCalledWith('chat_260614_120000_0a0a')
  })

  it('opens a specific source chat message when a message id exists', async () => {
    const user = userEvent.setup()
    const onOpenChatMessage = vi.fn()
    render(
      <SourceChatReferenceDisplay
        chatId="chat_260614_120000_0a0a"
        messageId="msg_1"
        title="Planning"
        onOpenChat={() => undefined}
        onOpenChatMessage={onOpenChatMessage}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Open chat Planning' }))

    expect(onOpenChatMessage).toHaveBeenCalledWith('chat_260614_120000_0a0a', 'msg_1')
  })
})
