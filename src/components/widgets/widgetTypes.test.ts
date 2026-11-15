import { describe, expect, expectTypeOf, it } from 'vitest'
import { widgets } from './widgetMap'
import type { LazyWidget, WidgetProps } from './widgetTypes'

describe('widget types', () => {
  it('a widget gets the record of its kind', () => {
    expectTypeOf<WidgetProps<'paper'>['record']['id']>().toEqualTypeOf<string>()
    expectTypeOf<WidgetProps['onChange']>().toEqualTypeOf<(key: string, value: unknown) => void>()
    expectTypeOf(widgets.linkedObject).toEqualTypeOf<LazyWidget<'paper'>>()
    expect(Object.keys(widgets)).toContain('linkedObject')
  })
})
