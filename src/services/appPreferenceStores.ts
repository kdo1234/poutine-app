/** The stores of the Settings display preferences (src/domain/appPreferences.ts); each one's setting applies as soon as it changes. */
import {
  lanOllamaEnabledFrom, lanOllamaEnabledSettingKey, notificationPreviewsFrom, notificationsEnabledFrom, notificationsEnabledSettingKey, notificationPreviewsSettingKey,
} from '../domain/appPreferences'
import { createAppSettingStore } from './appSettingStore'
import { settingStore } from './settingStore'

export const weekStartStore = settingStore('weekStart')

export const notificationPreviewsStore = createAppSettingStore({ key: notificationPreviewsSettingKey, from: notificationPreviewsFrom })

/** The same store Settings writes: Learn's due date follows the hour as soon as it changes. */
export const learnDayStartHourStore = settingStore('learnDayStartHour')

/** Settings → Notifications → System notifications: the same `notificationsEnabled` the palette command and the app shell write. */
export const notificationsEnabledStore = createAppSettingStore({ key: notificationsEnabledSettingKey, from: notificationsEnabledFrom })

/** Settings → Paired Mac Ollama: whether this device lists and uses the models a paired Mac shares. */
export const lanOllamaEnabledStore = createAppSettingStore({ key: lanOllamaEnabledSettingKey, from: lanOllamaEnabledFrom })
