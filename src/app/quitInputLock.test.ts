import { describe, expect, it } from 'vitest'
import { appKeysSuspended } from '../components/modalLayer'
import { lockInputForQuit, locksInputForFlushReason, releaseQuitInputLock } from './quitInputLock'
import { windowIsQuitting } from './windowQuitState'

describe('lockInputForQuit (STORE-4: an edit typed during the quit is refused, not lost)', () => {
  it('locks only for the quit flush', () => {
    expect(locksInputForFlushReason('before-quit')).toBe(true)
    for (const reason of ['window-close', 'pagehide', 'beforeunload', 'main-process-request', 'vault-switch']) {
      expect(locksInputForFlushReason(reason)).toBe(false)
    }
  })

  it('shows Quitting…, holds the app inert, blurs the editor and refuses every editing event', () => {
    document.body.innerHTML = '<div id="root"><textarea aria-label="Body"></textarea></div>'
    const root = document.getElementById('root')!
    const editor = document.querySelector('textarea')!
    editor.focus()
    expect(document.activeElement).toBe(editor)

    lockInputForQuit()
    lockInputForQuit()

    const screens = document.querySelectorAll('.app-quit-screen')
    expect(screens).toHaveLength(1)
    const status = screens[0]!.querySelector('[role="status"]')!
    expect(status.getAttribute('aria-label')).toBe('Quitting…')
    expect(status.textContent).toBe('Quitting…')
    expect(root.hasAttribute('inert')).toBe(true)
    expect(screens[0]!.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).not.toBe(editor)
    expect(appKeysSuspended()).toBe(true)

    const seen: string[] = []
    for (const type of ['keydown', 'keypress', 'beforeinput', 'compositionstart', 'paste', 'cut', 'drop']) {
      editor.addEventListener(type, () => seen.push(type))
      const event = new Event(type, { bubbles: true, cancelable: true })
      editor.dispatchEvent(event)
      expect(event.defaultPrevented, type).toBe(true)
    }
    expect(seen).toEqual([])
  })

  it('a cancelled quit releases the lock and the quit flag: the screen goes, the app wakes, edits and focus return, the draft stays', () => {
    document.body.innerHTML = '<div id="root"><textarea aria-label="Body"></textarea></div>'
    const root = document.getElementById('root')!
    const editor = document.querySelector('textarea')!
    editor.value = 'unsaved draft'
    editor.focus()
    lockInputForQuit()
    expect(windowIsQuitting()).toBe(true)

    releaseQuitInputLock()
    releaseQuitInputLock()

    expect(document.querySelectorAll('.app-quit-screen')).toHaveLength(0)
    expect(root.hasAttribute('inert')).toBe(false)
    expect(appKeysSuspended()).toBe(false)
    expect(windowIsQuitting()).toBe(false)
    expect(document.activeElement).toBe(editor)
    expect(editor.value).toBe('unsaved draft')
    const event = new Event('keydown', { bubbles: true, cancelable: true })
    editor.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    // A later quit locks again.
    lockInputForQuit()
    expect(document.querySelectorAll('.app-quit-screen')).toHaveLength(1)
    releaseQuitInputLock()
  })
})
