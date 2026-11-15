import { describe, expect, it } from 'vitest'
import { isNotificationKind, notificationContent, type NotificationKind } from './notificationContent'

describe('notificationContent (C5)', () => {
  const payload = { title: 'Plan the offsite with the design team', body: '/Users/someone/Downloads/salary-review.pdf' }

  it.each<NotificationKind>(['chat-reply', 'eval-finished', 'download-complete', 'download-failed', 'backup-saved', 'agent-run-failed', 'routine-finished', 'routine-failed', 'routine-approvals-waiting'])(
    'a locked app posts %s with generic copy only',
    (kind) => {
      const locked = notificationContent(kind, payload, { locked: true, previews: 'unlocked' })
      expect(locked.title).not.toContain('offsite')
      expect(locked.body).not.toContain('salary')
      expect(locked.title.length).toBeGreaterThan(0)
      expect(notificationContent(kind, payload, { locked: false, previews: 'unlocked' })).toEqual(payload)
    },
  )

  it.each([
    ['unlocked', true, false],
    ['unlocked', false, true],
    ['always', true, true],
    ['always', false, true],
    ['never', true, false],
    ['never', false, false],
  ] as const)('previews %s with the app locked=%s shows the payload: %s', (previews, locked, shown) => {
    expect(notificationContent('chat-reply', payload, { locked, previews })).toEqual(shown ? payload : { title: 'Poutine', body: 'Chat reply ready' })
  })

  it('knows only its own kinds', () => {
    expect(isNotificationKind('chat-reply')).toBe(true)
    expect(isNotificationKind('toString')).toBe(false)
    expect(isNotificationKind(undefined)).toBe(false)
  })
})
