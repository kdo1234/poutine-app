import { act, renderHook, waitFor } from '@testing-library/react'
import type { ThreadMessage } from '@assistant-ui/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { untitledChatTitle } from '../domain/chatSearch'
import * as notices from '../app/appNoticeStore'
import * as logger from '../services/logger'
import * as resolveView from '../services/readModel/client/resolveView'
import * as notificationPermission from '../app/notificationPermission'
import { useNotifications } from './useNotifications'

const prompt = [{ role: 'user', content: [{ type: 'text', text: 'Draft the salary review for the design team' }] }] as unknown as ThreadMessage[]

function installPlatform() {
  const notify = vi.fn(async () => ({ ok: true }))
  const reportLockState = vi.fn()
  window.poutine = {
    notify,
    reportLockState,
    isFocused: vi.fn(async () => false),
    requestNotificationPermission: vi.fn(async () => ({ granted: true })),
  } as unknown as typeof window.poutine
  return { notify, reportLockState }
}

afterEach(() => {
  delete window.poutine
})

describe('useNotifications (C5)', () => {
  it.each([
    [false, { kind: 'chat-reply', title: 'Draft the salary review for the design team', body: 'Chat response complete.' }],
    [true, { kind: 'chat-reply', title: 'Poutine', body: 'Chat reply ready' }],
  ])('locked %s: a chat reply notification shows the prompt only while unlocked', async (locked, expected) => {
    const { notify, reportLockState } = installPlatform()
    const { result } = renderHook(() => useNotifications({ locked }))
    act(() => result.current.setNotificationsEnabled(true))
    act(() => result.current.showChatResponseNotification('chat_1', prompt))
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    expect(notify).toHaveBeenCalledWith({ ...expected, command: { id: 'open.chat', objectId: 'chat_1' } })
    expect(reportLockState).toHaveBeenLastCalledWith(locked)
  })

  it("an untitled chat isn't named in the notice", async () => {
    const { notify } = installPlatform()
    const { result } = renderHook(() => useNotifications({ locked: false }))
    act(() => result.current.setNotificationsEnabled(true))
    act(() => result.current.showChatResponseNotification('chat_1', []))
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: untitledChatTitle }))
  })

  it('logs a failed chat-title read and still names the prompt', async () => {
    const { notify } = installPlatform()
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    vi.spyOn(resolveView, 'resolveReadModelView').mockRejectedValue(new Error('index down'))
    const { result } = renderHook(() => useNotifications({ locked: false }))
    act(() => result.current.setNotificationsEnabled(true))
    act(() => result.current.showChatResponseNotification('chat_1', prompt))
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Draft the salary review for the design team' }))
    expect(logged).toHaveBeenCalledWith('index.chat_notification_title_failed', expect.any(Error))
  })

  it('reports a rejected notification permission and stays off', async () => {
    installPlatform()
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    vi.spyOn(notificationPermission, 'requestNotificationPermission').mockRejectedValue(new Error('denied'))
    const { result } = renderHook(() => useNotifications({ locked: false }))
    await act(async () => { result.current.toggleNotifications() })
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(result.current.notificationsEnabled).toBe(false)
  })

  it('a locked app posts generic copy for an eval notification and tells main when the lock changes', () => {
    const { notify, reportLockState } = installPlatform()
    const { result, rerender } = renderHook(({ locked }) => useNotifications({ locked }), { initialProps: { locked: false } })
    act(() => result.current.setNotificationsEnabled(true))
    rerender({ locked: true })
    expect(reportLockState).toHaveBeenLastCalledWith(true)
    act(() => result.current.showCompletionNotification('eval-finished', 'Poutine Eval', 'salary-review.json saved.'))
    expect(notify).toHaveBeenCalledWith({ kind: 'eval-finished', title: 'Poutine', body: 'Eval work finished', command: undefined })
  })
})
