import type { NotificationKind, NotificationText } from '../src/domain/notificationContent'
import type { NoticeEvent } from '../src/platform/noticeChannel'

type MainFailureCode = 'quick-entry-failed' | 'send-to-inbox-failed'

/** The Node errno (or CodedError code) of a failure: the notice's cause. Never the message (SEC-7). */
function errorCause(error: unknown): string | undefined {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && code.length > 0 && code.length <= 64 ? code : undefined
}

const osText: Record<MainFailureCode, NotificationText> = {
  'quick-entry-failed': { title: 'Quick Entry', body: 'The clipboard could not be read.' },
  'send-to-inbox-failed': { title: 'Send to Inbox', body: 'The selection could not be sent to Inbox.' },
}

/**
 * The in-app record of a shortcut-started action that failed (docs/design/notice-channel.md, unit 4).
 * Send to Inbox can start with no window focused, so main also posts the OS notification and says so
 * through `osPosted`; the tray count then skips it. Quick Entry opens a window, so it posts none
 * unless no window can take the notice.
 */
export function mainFailureNotice(code: MainFailureCode, error: unknown): NoticeEvent {
  const cause = errorCause(error)
  return {
    key: code,
    op: 'raise',
    code,
    ...(cause ? { cause } : {}),
    ...(code === 'send-to-inbox-failed' ? { osPosted: true } : {}),
  }
}

type Deliver = {
  /** The window that takes the notice, if one is open. */
  window: { send(notice: NoticeEvent): void } | null
  postOs(kind: NotificationKind, text: NotificationText): void
}

/**
 * Sends the notice to the window. With no window the notice would be lost, which the native box
 * never allowed, so the OS notification carries it instead (and `osPosted` is set on what is sent).
 */
export function deliverMainFailure(code: MainFailureCode, error: unknown, deliver: Deliver) {
  const notice = mainFailureNotice(code, error)
  const needsOs = code === 'send-to-inbox-failed' || deliver.window === null
  if (needsOs) deliver.postOs(code, osText[code])
  deliver.window?.send(needsOs ? { ...notice, osPosted: true } : notice)
}

/** The restart failure stays a native box: the app is going away, so a window notice would not outlive it. */
export function showRestartFailureBox(message: string, showErrorBox: (title: string, content: string) => void) {
  showErrorBox('Restart Poutine', message)
}
