import type { SystemLocale } from '../src/domain/appLocale'

/** The macOS user defaults reader (`systemPreferences.getUserDefault`); absent off macOS. */
export type UserDefaultsReader = ((key: string, type: 'boolean' | 'dictionary') => unknown) | undefined

/**
 * D4 (L10N-4/5/6): what the renderer's app locale needs from the OS, read in main at window
 * creation. Chromium's Intl derives the hour cycle and week start from the language only, so the
 * Mac's "24-hour time" toggle (AppleICUForce24HourTime / AppleICUForce12HourTime) and its first
 * weekday (AppleFirstWeekday, `{ gregorian: 1…7 }`) come from the user defaults here.
 * src/domain/appLocale.ts builds the tag; this only reports.
 */
export function readSystemLocale(tag: string, readDefault: UserDefaultsReader): SystemLocale {
  const read = (key: string, type: 'boolean' | 'dictionary'): unknown => {
    try {
      return readDefault?.(key, type)
    } catch {
      // best-effort: a locale default that cannot be read is unset
      return undefined
    }
  }
  const hourCycle = read('AppleICUForce24HourTime', 'boolean') === true ? 'h23'
    : read('AppleICUForce12HourTime', 'boolean') === true ? 'h12'
      : undefined
  const weekdays = read('AppleFirstWeekday', 'dictionary')
  const firstWeekday = weekdays && typeof weekdays === 'object' ? (weekdays as Record<string, unknown>).gregorian : undefined
  return {
    tag,
    ...(hourCycle ? { hourCycle } : {}),
    ...(typeof firstWeekday === 'number' && Number.isInteger(firstWeekday) && firstWeekday >= 1 && firstWeekday <= 7 ? { firstWeekday } : {}),
  }
}
