import { holdAppInert } from '../components/holdAppInert'
import { holdLockKeys } from '../components/modalLayer'
import { clearWindowQuitting, markWindowQuitting } from './windowQuitState'
import { quitFlushReason } from '../platform/unsavedFlushBridge'

/** Every event that can change an editor's text: a key, typed or IME text, paste, cut, drop. */
const editEvents = ['keydown', 'keypress', 'beforeinput', 'compositionstart', 'paste', 'cut', 'drop'] as const

let quitScreen: HTMLElement | null = null
let releaseLock: (() => void) | null = null

export function locksInputForFlushReason(reason: string): boolean {
  return reason === quitFlushReason
}

function refuseEdit(event: Event) {
  event.preventDefault()
  event.stopImmediatePropagation()
}

/**
 * The quit's flush is the window's last save: main closes the window after the shutdown and
 * never asks again, and a managed-dev quit exits without closing it at all. So once that flush
 * starts this window takes no more edits (STORE-4): it shows "Quitting…" over the app, holds the
 * app inert, blurs the focused editor and refuses every editing event. It runs before the flush
 * reads the drafts. It is released only when main cancels the quit (`releaseQuitInputLock`);
 * otherwise the window closes next.
 */
export function lockInputForQuit(): void {
  if (quitScreen) return
  const screen = document.createElement('div')
  screen.className = 'app-quit-screen'
  const indicator = document.createElement('div')
  indicator.className = 'progress-indicator'
  indicator.setAttribute('role', 'status')
  indicator.setAttribute('aria-live', 'polite')
  indicator.setAttribute('aria-busy', 'true')
  indicator.setAttribute('aria-label', 'Quitting…')
  const mark = document.createElement('span')
  mark.className = 'progress-indicator-mark'
  mark.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.className = 'progress-indicator-label'
  label.textContent = 'Quitting…'
  indicator.append(mark, label)
  screen.append(indicator)
  for (const type of editEvents) window.addEventListener(type, refuseEdit, { capture: true })
  const focused = document.activeElement
  if (focused instanceof HTMLElement) focused.blur()
  document.body.append(screen)
  const releaseInert = holdAppInert(screen)
  const releaseKeys = holdLockKeys()
  quitScreen = screen
  releaseLock = () => {
    for (const type of editEvents) window.removeEventListener(type, refuseEdit, { capture: true })
    releaseInert()
    releaseKeys()
    screen.remove()
    quitScreen = null
    releaseLock = null
    clearWindowQuitting()
    // The editor was blurred for the lock: put focus back where it was.
    if (focused instanceof HTMLElement && focused.isConnected) focused.focus()
  }
  markWindowQuitting()
}

/**
 * Main cancelled the quit (Keep Open in the "changes could not be saved" question): the window
 * takes edits again. Unsaved edits stay in the drafts; nothing here touches them.
 */
export function releaseQuitInputLock(): void {
  releaseLock?.()
}
