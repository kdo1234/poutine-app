import { describe, expect, expectTypeOf, it } from 'vitest'
import type { SettingsPanelProps } from './settingsPanelProps'
import { baseProps } from './settingsPanelTestProps'

describe('settings panel props', () => {
  it('keeps the view-state reset callback on the panel props', () => {
    expectTypeOf<SettingsPanelProps['onResetViewState']>().toEqualTypeOf<() => void>()
    expect(baseProps().onResetViewState).toEqual(expect.any(Function))
  })
})
