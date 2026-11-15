/**
 * Device-local display preferences the Settings screen sets (F11): the first day of the week
 * (C4), what a system notification may show (C5) and the hour Learn's day starts (B3, LR13).
 * Each has its settings key, its choices and a reader that falls back to the default for a
 * missing or unknown value. The stores that apply them live in src/services/appPreferenceStores.ts.
 */
import { readSetting } from './settings/readSetting'
import { type WeekStart, weekStartDay, weekStartOptions } from './settings/settingRegistries'

export { weekStartDay, weekStartOptions, type WeekStart }

export function weekStartFrom(settings: unknown): WeekStart {
  return readSetting(settings, 'weekStart')
}

export const notificationPreviewsSettingKey = 'notificationPreviews'
export const notificationPreviewsOptions = ['unlocked', 'always', 'never'] as const
export type NotificationPreviews = (typeof notificationPreviewsOptions)[number]

export function notificationPreviewsFrom(settings: unknown): NotificationPreviews {
  return readSetting(settings, 'notificationPreviews')
}

/** The hour (0 to 23) Learn's day starts; the default when the setting is missing or not a whole hour in range. */
export function learnDayStartHourFrom(settings: unknown): number {
  return readSetting(settings, 'learnDayStartHour')
}

export const notificationsEnabledSettingKey = 'notificationsEnabled'

export function notificationsEnabledFrom(settings: unknown): boolean {
  return readSetting(settings, 'notificationsEnabled')
}

export const lanOllamaEnabledSettingKey = 'lanOllamaEnabled'

/** Whether this iPhone or iPad may use a paired Mac's shared Ollama (on unless switched off). A Mac reads the default true: the setting applies on iPad and iPhone. */
export function lanOllamaEnabledFrom(settings: unknown): boolean {
  return readSetting(settings, 'lanOllamaEnabled')
}
