import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import type { LooseHooks } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { calendarKinds, calendarKindToggles, withCalendarFilter } from './calendarKinds'

const calendarOrder = (kind: ObjectKind) => ((uiHooks as LooseHooks)[kind]?.calendarOrder as (() => number) | undefined)?.() ?? 0

describe('calendarKinds', () => {
  it('calendarKinds is every kind whose schema has a calendar, in calendar order', () => {
    const expected = objectKinds.filter((kind) => objectSchemas[kind].calendar).sort((left, right) => calendarOrder(left) - calendarOrder(right))
    expect(calendarKinds).toEqual(expected)
  })

  it('a toggle changes one kind or the tasks-only choice and leaves the rest', () => {
    const all = { kinds: calendarKindToggles(true), openTasksOnly: true }
    expect(withCalendarFilter(all, 'note', false)).toEqual({ kinds: { ...all.kinds, note: false }, openTasksOnly: true })
    expect(withCalendarFilter(all, 'openTasksOnly', false)).toEqual({ kinds: all.kinds, openTasksOnly: false })
  })
})
