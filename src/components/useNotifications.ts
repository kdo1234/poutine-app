import type { ThreadMessage } from '@assistant-ui/react'
import { useEffect, useRef, useState } from 'react'
import { textFromThreadMessage } from '../app/appHelpers'
import { notificationContent, type NotificationKind } from '../domain/notificationContent'
import { chatSearchRowById } from '../app/chatReadModelRows'
import type { PoutineAppCommand } from '../platform/appCommandTypes'
import { platformApi, platformMethod } from '../platform/platformApi'
import { requestNotificationPermission } from '../app/notificationPermission'
import { useLocationRevokedNotice } from '../app/useLocationRevokedNotice'
import { notificationPreviewsStore } from '../services/appPreferenceStores'
import { useReadModel } from '../app/readModel/useReadModel'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { untitledChatTitle } from '../domain/chatSearch'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { logRuntimeError } from '../services/logger'

/**
 * Completion notifications; a chat's saved title is read through the primary vault's read model.
 * The only poster of the renderer's notifications: while the app is locked each one carries
 * generic copy (C5, src/domain/notificationContent.ts), and main hears the lock state for its own.
 */
export function useNotifications(privacy: { locked: boolean }) {
  const { primary: readModel } = useReadModel()
  const lockedRef = useRef(privacy.locked)
  useLocationRevokedNotice()
  useEffect(() => { void notificationPreviewsStore.load() }, [])
  const notificationsChangedBeforeSettingsLoadRef = useRef(false)
  const notificationsEnabledRef = useRef(false)
  const [notificationsEnabled, setNotificationsEnabled] = useState(false)

  useEffect(() => {
    notificationsEnabledRef.current = notificationsEnabled
  }, [notificationsEnabled])

  useEffect(() => {
    lockedRef.current = privacy.locked
    platformMethod('reportLockState')?.(privacy.locked)
  }, [privacy.locked])

  function showCompletionNotification(kind: NotificationKind, title: string, body: string, command?: PoutineAppCommand) {
    if (!notificationsEnabledRef.current) return
    const content = notificationContent(kind, { title, body }, { locked: lockedRef.current, previews: notificationPreviewsStore.get() })
    const api = platformApi()
    if (api?.notify) {
      // best-effort: a completion notification is optional; a refused post is not retried
      void api.notify({ kind, ...content, command }).catch(() => undefined)
      return
    }
    void (async () => {
      try {
        const allowed = await requestNotificationPermission()
        if (allowed && typeof Notification !== 'undefined') new Notification(content.title, { body: content.body })
      } catch {
        // best-effort: a browser notification is optional; a refused permission or constructor leaves it unsent
      }
    })()
  }

  async function chatNotificationTitle(threadId: string | undefined, messages: readonly ThreadMessage[]) {
    // An unavailable read model (no index loaded) has no saved title: fall back to the messages.
    const savedTitle = threadId
      ? await resolveReadModelView(readModel, (view) => chatSearchRowById(view, threadId)?.title.trim()).catch((error: unknown) => { logRuntimeError('index.chat_notification_title_failed', error); return '' })
      : ''
    // A search row with no title is named with the chat id (list SQL). That is not a name.
    if (savedTitle && savedTitle !== untitledChatTitle && savedTitle !== threadId) return savedTitle
    const firstUserMessage = messages.find((message) => message.role === 'user')
    const userText = firstUserMessage ? textFromThreadMessage(firstUserMessage).replace(/\s+/gu, ' ').trim() : ''
    if (userText) return userText.length > 52 ? `${userText.slice(0, 52)}…` : userText
    return untitledChatTitle
  }

  function showChatResponseNotification(threadId: string | undefined, messages: readonly ThreadMessage[], body = 'Chat response complete.') {
    if (!notificationsEnabledRef.current) return
    void (async () => {
      const focused = window.poutine?.isFocused ? await window.poutine.isFocused() : document.hasFocus()
      if (focused) return
      // A locked app never reads the chat's title or prompt for the notification.
      const title = lockedRef.current ? '' : await chatNotificationTitle(threadId, messages)
      showCompletionNotification('chat-reply', title, body, threadId ? { id: 'open.chat', objectId: threadId } : undefined)
    // best-effort: a chat completion notification is skipped when focus cannot be read
    })().catch(() => undefined)
  }

  function toggleNotifications() {
    notificationsChangedBeforeSettingsLoadRef.current = true
    if (notificationsEnabled) {
      setNotificationsEnabled(false)
      return
    }
    void (async () => {
      try {
        const allowed = await requestNotificationPermission()
        if (allowed) setNotificationsEnabled(true)
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
  }

  return {
    notificationsEnabled,
    setNotificationsEnabled,
    notificationsChangedBeforeSettingsLoadRef,
    showCompletionNotification,
    showChatResponseNotification,
    toggleNotifications,
  }
}
