import { compareText } from './appLocale'
import { compareCodePoints } from './compareCodePoints'
import type { KindCapability } from './kindTypes.generated'

export type CalendarItemKind = KindCapability['calendar']

export type CalendarIndexRow = {
  kind: CalendarItemKind
  id: string
  date: string
}

type DatedCalendarEntry = {
  date: string
  pinned?: boolean
  kind: string
  title: string
}

export function calendarEntriesByDateFrom<T extends DatedCalendarEntry>(entries: readonly T[]): Record<string, T[]> {
  const byDate = entries.reduce<Record<string, T[]>>((acc, entry) => {
    acc[entry.date] = [...(acc[entry.date] ?? []), entry]
    return acc
  }, {})
  for (const [key, group] of Object.entries(byDate)) {
    byDate[key] = group.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || compareCodePoints(a.kind, b.kind) || compareText(a.title, b.title))
  }
  return byDate
}
