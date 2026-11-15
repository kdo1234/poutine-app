import { useSyncExternalStore } from 'react'
import { isIPadDeviceClass, type DeviceClass } from './deviceClass'
import { usePlatformUiPolicy, type NoteEditorToolbar } from './platformPolicy'

/**
 * Below this window width an iPad (Slide Over, a third of Split View, a narrow Stage Manager
 * window) is as narrow as an iPhone: the top toolbar would not fit, so it gets the keyboard pill
 * and bottom bar instead.
 */
const compactNoteToolbarWidth = 500

export function noteEditorToolbarFor(policy: NoteEditorToolbar, deviceClass: DeviceClass, windowWidth: number): NoteEditorToolbar {
  if (policy === 'bar' && isIPadDeviceClass(deviceClass) && windowWidth < compactNoteToolbarWidth) return 'pill'
  return policy
}

const compactQuery = `(max-width: ${compactNoteToolbarWidth - 1}px)`

function subscribeCompact(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined
  const query = window.matchMedia(compactQuery)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function compactWindow() {
  return typeof window !== 'undefined' && window.innerWidth < compactNoteToolbarWidth
}

/** The note editor's toolbar here and now: the platform's, with a narrow iPad window on the pill. */
export function useNoteEditorToolbar(): NoteEditorToolbar {
  const policy = usePlatformUiPolicy()
  // Only crossing the threshold re-renders: the snapshot is whether the window is narrow, not its width.
  const compact = useSyncExternalStore(subscribeCompact, compactWindow, () => false)
  return noteEditorToolbarFor(policy.noteEditorToolbar, policy.deviceClass, compact ? 0 : compactNoteToolbarWidth)
}
