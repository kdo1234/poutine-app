import { describe, expect, it } from 'vitest'
import { windowCloseAction, windowToShowOnActivate } from './lastWindowClosePolicy'

describe('closing the last window on macOS hides it (LR4, D3)', () => {
  it('hides only the last window on darwin while the app is not quitting', () => {
    expect(windowCloseAction({ platform: 'darwin', quitting: false, lastOpenWindow: true })).toBe('hide')
    expect(windowCloseAction({ platform: 'darwin', quitting: true, lastOpenWindow: true })).toBe('close')
    expect(windowCloseAction({ platform: 'darwin', quitting: false, lastOpenWindow: false })).toBe('close')
    expect(windowCloseAction({ platform: 'win32', quitting: false, lastOpenWindow: true })).toBe('close')
  })

  it('activate shows a hidden window again, and nothing while one is visible', () => {
    const window = (visible: boolean, destroyed = false) => ({ isVisible: () => visible, isDestroyed: () => destroyed })
    const hidden = window(false)
    expect(windowToShowOnActivate([window(false, true), hidden])).toBe(hidden)
    expect(windowToShowOnActivate([hidden, window(true)])).toBeNull()
    expect(windowToShowOnActivate([])).toBeNull()
  })
})
