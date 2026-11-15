import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAppNoticesForTest, useAppNotices } from '../app/appNoticeStore'
import { AssistantChatTitleField } from './AssistantChatChrome'

const renameVaultChat = vi.hoisted(() => vi.fn())
vi.mock(import('../services/chatVault'), async (importOriginal) => ({ ...(await importOriginal()), renameVaultChat }))

describe('the chat title field', () => {
  afterEach(cleanup)

  it('a rename that fails shows a notice and puts the old name back', async () => {
    renameVaultChat.mockRejectedValue(new Error('disk full'))
    resetAppNoticesForTest()
    const tray = renderHook(() => useAppNotices())
    render(<AssistantChatTitleField vaultPath="/vault" chatId="chat_260509_120000_0a0a" title="Old name" disabled={false} onRenamed={vi.fn()} />)
    const field = screen.getByLabelText('Chat name')
    fireEvent.change(field, { target: { value: 'New name' } })
    await act(async () => { fireEvent.blur(field) })
    await waitFor(() => expect(tray.result.current.map((notice) => notice.key)).toContain('chat-save-failed:chat_260509_120000_0a0a:name'))
    expect(screen.getByLabelText('Chat name')).toHaveValue('Old name')
  })
})
