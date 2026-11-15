import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { isRecord } from '../src/domain/unknownText'
import type { NotificationPreviews } from '../src/domain/appPreferences'
import type { NotificationPrivacy } from '../src/domain/notificationContent'

/**
 * A renderer's system notification (`app:notify`) and what its click does. The click runs the
 * command the window asked for in THAT window: a notification about a task in vault A must
 * never open in whichever window happens to be focused when it is clicked, which may show
 * vault B. When the window is gone by then, the click does nothing.
 *
 * The command comes from the untrusted renderer (SEC-1): only its own command fields pass,
 * never `shareId` (a Mac share only main may hand to a page).
 */
export function notificationCommand(value: unknown): PoutineAppCommand | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  const { shareId: _shareId, ...command } = value as PoutineAppCommand
  return command
}

/** The click handler of a notification posted by `sender`, or null when it carries no command. */
export function notificationClickHandler<W>(
  sender: W | null,
  command: unknown,
  deps: { isLive: (window: W) => boolean; send: (command: PoutineAppCommand, window: W) => void },
): (() => void) | null {
  const parsed = notificationCommand(command)
  if (!parsed) return null
  return () => {
    if (sender !== null && deps.isLive(sender)) deps.send(parsed, sender)
  }
}

/**
 * C5: which windows told main they are locked (`app:lock-state`). While no window is open, or any
 * open window is locked or has not reported yet (fail closed: with no window nothing says the app
 * is unlocked, and a window still loading may be locked), main's own
 * notifications (downloads, backups, scheduled agent runs) carry generic copy, the same rule the
 * renderer applies (src/domain/notificationContent.ts).
 */
export function createNotificationPrivacy() {
  const reported = new Set<number>()
  const locked = new Set<number>()
  return {
    /** Records a window's lock state; true on its first report, so the caller forgets it when it closes. */
    report(windowId: number, isLocked: boolean): boolean {
      const first = !reported.has(windowId)
      reported.add(windowId)
      if (isLocked) locked.add(windowId)
      else locked.delete(windowId)
      return first
    },
    forget(windowId: number): void {
      reported.delete(windowId)
      locked.delete(windowId)
    },
    /** `openWindowIds`: every open window's id (the ids `report` gets). */
    privacy: (openWindowIds: Iterable<number>, previews: NotificationPreviews): NotificationPrivacy => {
      const open = [...openWindowIds]
      return { locked: open.length === 0 || open.some((windowId) => locked.has(windowId) || !reported.has(windowId)), previews }
    },
  }
}
