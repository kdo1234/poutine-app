import { describe, expect, it } from 'vitest'
import { notificationContent } from '../src/domain/notificationContent'
import { createNotificationPrivacy, notificationClickHandler, notificationCommand } from './appNotification'

type FakeWindow = { id: number; live: boolean }

describe('notification clicks (SEC-1)', () => {
  it('runs the command in the window that posted the notification', () => {
    const sent: Array<{ command: unknown; window: number }> = []
    const windowA: FakeWindow = { id: 1, live: true }
    const click = notificationClickHandler(windowA, { id: 'open.object', objectId: 'task_1' }, {
      isLive: (window) => window.live,
      send: (command, window) => sent.push({ command, window: window.id }),
    })
    click?.()
    expect(sent).toEqual([{ command: { id: 'open.object', objectId: 'task_1' }, window: 1 }])
  })

  it('does nothing once the posting window is gone, never running in another window', () => {
    const sent: unknown[] = []
    const windowA: FakeWindow = { id: 1, live: true }
    const click = notificationClickHandler(windowA, { id: 'open.object', objectId: 'task_1' }, { isLive: (window) => window.live, send: (command) => sent.push(command) })
    windowA.live = false
    click?.()
    expect(sent).toEqual([])
    expect(notificationClickHandler<FakeWindow>(null, { id: 'open.object' }, { isLive: () => true, send: (command) => sent.push(command) })?.()).toBeUndefined()
    expect(sent).toEqual([])
  })

  it('passes only a command with an id, and never a share claim', () => {
    expect(notificationCommand({ id: 'quickEntry.open', shareId: 'share_x', text: 'hi' })).toEqual({ id: 'quickEntry.open', text: 'hi' })
    expect(notificationCommand({ text: 'hi' })).toBeNull()
    expect(notificationCommand('open.object')).toBeNull()
    expect(notificationClickHandler({ id: 1 }, undefined, { isLive: () => true, send: () => undefined })).toBeNull()
  })
})

describe('main notification privacy (C5)', () => {
  it('is locked while any open window says so, and forgets a closed window', () => {
    const tracker = createNotificationPrivacy()
    expect(tracker.report(1, true)).toBe(true)
    expect(tracker.report(2, false)).toBe(true)
    expect(tracker.privacy([1, 2], 'unlocked')).toEqual({ locked: true, previews: 'unlocked' })
    expect(tracker.report(1, false)).toBe(false)
    expect(tracker.privacy([1, 2], 'unlocked')).toEqual({ locked: false, previews: 'unlocked' })
    expect(tracker.report(2, true)).toBe(false)
    tracker.forget(2)
    expect(tracker.privacy([1], 'unlocked')).toEqual({ locked: false, previews: 'unlocked' })
  })

  it('fails closed: an open window that has not reported counts as locked until it says it is not', () => {
    const tracker = createNotificationPrivacy()
    expect(tracker.privacy([7], 'unlocked')).toEqual({ locked: true, previews: 'unlocked' })
    tracker.report(7, false)
    expect(tracker.privacy([7], 'unlocked')).toEqual({ locked: false, previews: 'unlocked' })
    expect(tracker.privacy([7, 8], 'unlocked')).toEqual({ locked: true, previews: 'unlocked' })
  })

  it('fails closed with no window open: nothing says the app is unlocked', () => {
    const tracker = createNotificationPrivacy()
    expect(tracker.privacy([], 'unlocked')).toEqual({ locked: true, previews: 'unlocked' })
    tracker.report(7, false)
    expect(tracker.privacy([7], 'unlocked')).toEqual({ locked: false, previews: 'unlocked' })
    tracker.forget(7)
    expect(tracker.privacy([], 'unlocked')).toEqual({ locked: true, previews: 'unlocked' })
  })

  it('stays locked across the last window closing and a relaunch: only a window that reports unlocked unlocks', () => {
    const tracker = createNotificationPrivacy()
    tracker.report(1, true)
    tracker.forget(1)
    expect(tracker.privacy([], 'unlocked').locked).toBe(true)
    const relaunched = createNotificationPrivacy()
    expect(relaunched.privacy([], 'unlocked').locked).toBe(true)
    expect(relaunched.privacy([9], 'unlocked').locked).toBe(true)
  })

  it('shows text only when unlocked, and never while locked with no window', () => {
    const text = { title: 'Backup saved: Report', body: '/Users/example/Report' }
    const tracker = createNotificationPrivacy()
    expect(notificationContent('backup-saved', text, tracker.privacy([], 'unlocked'))).not.toEqual(text)
    tracker.report(3, false)
    expect(notificationContent('backup-saved', text, tracker.privacy([3], 'unlocked'))).toEqual(text)
  })
})
