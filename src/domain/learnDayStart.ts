import { localDateKeyForDayStart, nowDate } from './dateKeys'

// The hour Learn's day starts, kept apart from the card scheduler so the settings store that sets it
// does not pull the scheduler (and its FSRS library) into the startup chunk. The constant lives here,
// not in appPreferences, so the settings registry can call the setter without a cycle.
const defaultLearnDayStartHour = 4

let learnDayStartHourValue = defaultLearnDayStartHour

/** Settings → "Next day starts at" (B3): the hour Learn's day starts. */
export function setLearnDayStartHour(hour: number): void {
  learnDayStartHourValue = hour
}

/** The hour Learn's day starts (LR13, D9): 4, Anki's default, until Settings sets one. */
export function learnDayStartHour(): number {
  return learnDayStartHourValue
}

/**
 * Learn's day of an instant (default now, from the clock owner): the local day of `at − 4h` (LR13).
 * Due, the badge, the review session, streak and heatmap all key by it, so a review at 23:50 and
 * one at 00:10 fall on one Learn day.
 */
export function learnDayKey(at: Date = nowDate()): string {
  return localDateKeyForDayStart(at, learnDayStartHour())
}
