/**
 * C5 (SEC-9): what a system notification may show. Notifications sit in
 * Notification Center and on the lock screen, outside the app lock, so while
 * the app is locked every notification carries its kind's generic copy only:
 * no chat title, prompt text, file name, path, agent name or error text.
 * The renderer's poster (src/components/useNotifications.ts) and main's one
 * helper (electron/main.ts showSystemNotification) both go through here.
 */
import type { NotificationPreviews } from './appPreferences'

export type NotificationKind =
  | 'chat-reply'
  | 'eval-finished'
  | 'download-complete'
  | 'download-failed'
  | 'backup-saved'
  | 'agent-run-failed'
  | 'routine-finished'
  | 'routine-failed'
  | 'routine-approvals-waiting'
  | 'quick-entry-failed'
  | 'send-to-inbox-failed'

export type NotificationText = { title: string; body: string }

/** `previews` is Settings → Notifications → Show previews: when unlocked (the default), always, or never. */
export type NotificationPrivacy = { locked: boolean, previews: NotificationPreviews }

const genericNotificationText: Record<NotificationKind, NotificationText> = {
  'chat-reply': { title: 'Poutine', body: 'Chat reply ready' },
  'eval-finished': { title: 'Poutine', body: 'Eval work finished' },
  'download-complete': { title: 'Download complete', body: 'Open Poutine to see it.' },
  'download-failed': { title: 'Download failed', body: 'Open Poutine to see it.' },
  'backup-saved': { title: 'Vault backup saved', body: 'Open Poutine to see where.' },
  'agent-run-failed': { title: 'Scheduled agent run failed', body: 'See the run log in Settings → Sandboxed Agents.' },
  'routine-finished': { title: 'Routine finished', body: 'Open Poutine to see its report.' },
  'routine-failed': { title: 'Routine failed', body: 'Open Poutine to see its report.' },
  'routine-approvals-waiting': { title: 'Approvals waiting', body: 'Open Poutine to approve them.' },
  'quick-entry-failed': { title: 'Quick Entry failed', body: 'Open Poutine to see why.' },
  'send-to-inbox-failed': { title: 'Send to Inbox failed', body: 'Open Poutine to see why.' },
}

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && Object.hasOwn(genericNotificationText, value)
}

/** The text to post: the payload as given, or the kind's generic copy while the app is locked or the user hides previews. */
export function notificationContent(kind: NotificationKind, payload: NotificationText, privacy: NotificationPrivacy): NotificationText {
  const hidden = privacy.previews === 'never' || (privacy.previews === 'unlocked' && privacy.locked)
  return hidden ? genericNotificationText[kind] : payload
}
