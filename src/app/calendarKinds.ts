import { kindFacts } from '../domain/kindData'
import { objectKinds } from '../domain/objectKindConfig'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { uiHooks } from './kindHooks/uiHooks.generated'
import type { LooseHooks } from './kindHooks/kindHooks'
import type { CalendarFilterKey, CalendarFilters, CalendarItemKind } from './types'

const orderOf = (kind: ObjectKind) => ((uiHooks as LooseHooks)[kind]?.calendarOrder as (() => number) | undefined)?.() ?? 0

/** The kinds the calendar shows (a descriptor with `[calendar]`), in the calendar's order (each kind's `calendarOrder`). */
export const calendarKinds = objectKinds.filter((kind) => objectSchemas[kind].calendar).sort((a, b) => orderOf(a) - orderOf(b)) as CalendarItemKind[]

/** A kind's calendar checkbox label: its `labelPlural`. */
export const calendarKindLabel = (kind: CalendarItemKind) => kindFacts[kind].labelPlural

/** `filters` with one toggle changed: a kind's checkbox or `openTasksOnly`. */
export function withCalendarFilter(filters: CalendarFilters, key: CalendarFilterKey, value: boolean): CalendarFilters {
  return key === 'openTasksOnly' ? { ...filters, openTasksOnly: value } : { ...filters, kinds: { ...filters.kinds, [key]: value } }
}

/** Every calendar kind with the same toggle value. */
export function calendarKindToggles(value: boolean): CalendarFilters['kinds'] {
  return Object.fromEntries(calendarKinds.map((kind) => [kind, value])) as CalendarFilters['kinds']
}
