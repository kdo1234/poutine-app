import { describe, expect, it, vi } from 'vitest'
import { parseNoticeEvent, type NoticeEvent } from '../src/platform/noticeChannel'
import { deliverMainFailure, mainFailureNotice, showRestartFailureBox } from './mainFailureNotice'

function run(code: 'quick-entry-failed' | 'send-to-inbox-failed', error: unknown, windowOpen: boolean) {
  const sent: NoticeEvent[] = []
  const postOs = vi.fn()
  deliverMainFailure(code, error, { window: windowOpen ? { send: (n) => sent.push(n) } : null, postOs })
  return { sent, postOs }
}

describe('main failure notices', () => {
  it('sends quick-entry-failed with the errno as cause and posts no OS notification when a window is open', () => {
    const { sent, postOs } = run('quick-entry-failed', Object.assign(new Error('x'), { code: 'EACCES' }), true)
    expect(sent).toEqual([{ key: 'quick-entry-failed', op: 'raise', code: 'quick-entry-failed', cause: 'EACCES' }])
    expect(postOs).not.toHaveBeenCalled()
  })

  it('sends send-to-inbox-failed with osPosted and posts the OS notification when a window is open', () => {
    const { sent, postOs } = run('send-to-inbox-failed', new Error('no code'), true)
    expect(sent).toEqual([{ key: 'send-to-inbox-failed', op: 'raise', code: 'send-to-inbox-failed', osPosted: true }])
    expect(postOs).toHaveBeenCalledTimes(1)
    expect(postOs.mock.calls[0]?.[0]).toBe('send-to-inbox-failed')
  })

  it('with no window, both failures still reach the user through the OS notification', () => {
    for (const code of ['quick-entry-failed', 'send-to-inbox-failed'] as const) {
      const { sent, postOs } = run(code, new Error('x'), false)
      expect(sent).toEqual([])
      expect(postOs).toHaveBeenCalledTimes(1)
      expect(postOs.mock.calls[0]?.[0]).toBe(code)
    }
  })

  it('builds notices the IPC edge accepts and never carries the message', () => {
    const notice = mainFailureNotice('quick-entry-failed', Object.assign(new Error('secret /Users/me'), { code: 'EPERM' }))
    expect(parseNoticeEvent(notice)).toEqual(notice)
    expect(JSON.stringify(notice)).not.toContain('secret')
  })

  it('keeps the restart failure a native error box', () => {
    const box = vi.fn()
    showRestartFailureBox('boom', box)
    expect(box).toHaveBeenCalledWith('Restart Poutine', 'boom')
  })
})
