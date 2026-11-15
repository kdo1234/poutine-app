import { appLocale, firstWeekdayFor } from '../appLocale'
import { weekStartDay, type WeekStart } from '../appPreferences'
import { formatHourOfDay, formatWeekdayByIndex } from '../dateDisplay'

/** Computed choice text, by the names the table gives `labelFrom`. */
export const labelFunctions: Readonly<Record<string, (value: string | number) => string>> = {
  weekStartOptionLabel: (value) => {
    const day = weekStartDay(value as WeekStart)
    return day === null ? `System (${formatWeekdayByIndex(firstWeekdayFor(appLocale()))})` : formatWeekdayByIndex(day)
  },
  hourOfDayLabel: (value) => formatHourOfDay(Number(value)),
  secondsLabel: (value) => `${value} seconds`,
}
