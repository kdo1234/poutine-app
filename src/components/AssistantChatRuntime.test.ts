import { beforeEach, describe, expect, it, vi } from 'vitest'

const setTitle = vi.hoisted(() => vi.fn())
const breadcrumb = vi.hoisted(() => vi.fn())
const appendMessage = vi.hoisted(() => vi.fn())

vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({
  ...(await importOriginal()),
  recordRuntimeBreadcrumb: breadcrumb,
}))
vi.mock(import('../services/chatVault'), async (importOriginal) => ({
  ...(await importOriginal()),
  setVaultChatGeneratedTitle: setTitle,
  appendVaultChatMessage: appendMessage,
}))

import { act, renderHook } from '@testing-library/react'
import { dismissAppNotice, resetAppNoticesForTest, runAppNoticeAction, useAppNotices } from '../app/appNoticeStore'
import { assertChatMessageSaved } from '../services/chatMessageSaveGate'
import { createBrowserThreadListAdapter, createHistoryAppend } from './AssistantChatRuntime'

describe('the browser thread list adapter', () => {
  beforeEach(() => { setTitle.mockReset(); breadcrumb.mockReset(); appendMessage.mockReset() })

  it('logs a failed generated-title write and still returns the title stream', async () => {
    setTitle.mockRejectedValue(new Error('disk full'))
    const adapter = createBrowserThreadListAdapter('/v', async () => true)
    const stream = await adapter.generateTitle('chat_1', [])
    expect(stream).toBeTruthy()
    expect(breadcrumb).toHaveBeenCalledWith(expect.objectContaining({ event: 'generated_title_error' }))
  })

  it('settles a failed history append (assistant-ui does not catch it) and keeps the failure for the save gate', async () => {
    appendMessage.mockRejectedValue(new Error('disk full'))
    const append = createHistoryAppend('/v', async () => 'chat_1')
    const item = { parentId: null, message: { id: 'msg_fail0001', role: 'user', content: [] } } as never
    await expect(append(item)).resolves.toBeUndefined()
    expect(breadcrumb).toHaveBeenCalledWith(expect.objectContaining({ event: 'history_append_error' }))
    await expect(assertChatMessageSaved('msg_fail0001')).rejects.toThrow('could not be saved')
  })

  it('shows a Reply not saved notice with Retry for a failed assistant reply, and clears it when the retry saves', async () => {
    resetAppNoticesForTest()
    const { result } = renderHook(() => useAppNotices())
    const currentNotices = () => result.current
    appendMessage.mockRejectedValueOnce(new Error('disk full'))
    const append = createHistoryAppend('/v', async () => 'chat_1')
    await act(async () => { await append({ parentId: null, message: { id: 'msg_reply001', role: 'assistant', content: [] } } as never) })
    const notice = currentNotices().find((n) => n.key === 'chat-reply-not-saved:msg_reply001')
    expect(notice?.title).toBe('Reply not saved')
    appendMessage.mockResolvedValueOnce(undefined)
    act(() => { runAppNoticeAction(notice!.action!) })
    await vi.waitFor(() => { expect(currentNotices().some((n) => n.key === 'chat-reply-not-saved:msg_reply001')).toBe(false) })
    expect(appendMessage).toHaveBeenCalledTimes(2)
  })

  it('publishes no notice for a failed user message (the save gate handles it)', async () => {
    resetAppNoticesForTest()
    const { result } = renderHook(() => useAppNotices())
    const currentNotices = () => result.current
    appendMessage.mockRejectedValue(new Error('disk full'))
    await act(async () => { await createHistoryAppend('/v', async () => 'chat_1')({ parentId: null, message: { id: 'msg_user0002', role: 'user', content: [] } } as never) })
    expect(currentNotices()).toHaveLength(0)
  })

  it('drops the retry when the Reply not saved notice is dismissed', async () => {
    resetAppNoticesForTest()
    const { result } = renderHook(() => useAppNotices())
    appendMessage.mockReset()
    appendMessage.mockRejectedValueOnce(new Error('disk full'))
    await act(async () => { await createHistoryAppend('/v', async () => 'chat_1')({ parentId: null, message: { id: 'msg_reply003', role: 'assistant', content: [] } } as never) })
    const action = result.current.find((n) => n.key === 'chat-reply-not-saved:msg_reply003')!.action!
    act(() => { dismissAppNotice('chat-reply-not-saved:msg_reply003') })
    expect(result.current).toHaveLength(0)
    appendMessage.mockClear()
    await act(async () => { runAppNoticeAction(action); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(appendMessage).not.toHaveBeenCalled()
  })
})
