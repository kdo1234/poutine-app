import { useAppSetting } from '../app/useAppSetting'
import { requestNotificationPermission } from '../app/notificationPermission'
import { notificationPreviewsOptions, type NotificationPreviews } from '../domain/appPreferences'
import { notificationPreviewsStore, notificationsEnabledStore } from '../services/appPreferenceStores'
import { RadioGroup, SettingsToggleRow } from './FormAtoms'

const previewLabels: Record<NotificationPreviews, string> = {
  unlocked: 'When unlocked',
  always: 'Always',
  never: 'Never',
}

/** Turning notifications on asks for the system permission first and stays off when it is refused; turning them off asks nothing. */
async function setNotificationsEnabled(next: boolean) {
  try {
    if (!next || await requestNotificationPermission()) notificationsEnabledStore.set(next)
  } catch {
    // best-effort: the switch stays as it was.
  }
}

/** Settings › Notifications (F11, ST8, C5): the system-notification switch the sidebar used to hold, and when a notification may show its text. */
export function NotificationSettings() {
  const enabled = useAppSetting(notificationsEnabledStore)
  const previews = useAppSetting(notificationPreviewsStore)
  return (
    <section className="settings-section" aria-labelledby="settings-notifications-heading">
      <h2 id="settings-notifications-heading">Notifications</h2>
      <SettingsToggleRow
        title="System notifications"
        description="Tell me when a chat reply, a download or a routine finishes while Poutine is in the background."
        checked={enabled}
        onChange={(next) => { void setNotificationsEnabled(next) }}
      />
      <RadioGroup
        className="backend-options language-options"
        optionClassName="backend-option"
        label="Show previews"
        name="notification-previews"
        value={previews}
        disabled={!enabled}
        options={notificationPreviewsOptions.map((option) => ({ value: option, label: previewLabels[option] }))}
        onChange={(next) => notificationPreviewsStore.set(notificationPreviewsOptions.find((option) => option === next) ?? previews)}
      />
      <small>{previews === 'never' ? 'Notifications say only that something finished.' : previews === 'always' ? 'Notifications show chat titles and file names, even while the app is locked.' : 'Notifications show chat titles and file names, and say only that something finished while the app is locked.'}</small>
    </section>
  )
}
