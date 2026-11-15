import { afterEach, describe, expect, it } from 'vitest'
import { appFirstWeekday, setWeekStartOverride } from '../domain/appLocale'
import { weekStartDay } from '../domain/appPreferences'
import { SettingWriteRefused } from '../domain/settings/settingPatch'
import { resetSettingStoresForTests, settingStore } from './settingStore'

afterEach(() => {
  resetSettingStoresForTests()
  setWeekStartOverride(null)
})

describe('settingStore', () => {
  it('weekStart store sets the week start override on change', () => {
    setWeekStartOverride(null)
    settingStore('weekStart').set('monday')
    expect(appFirstWeekday()).toBe(weekStartDay('monday'))
  })

  it('a store refuses a wrong value', () => {
    expect(() => settingStore('theme').set('blue' as never)).toThrow(SettingWriteRefused)
  })

  it('the same store is returned twice', () => {
    expect(settingStore('theme')).toBe(settingStore('theme'))
  })
})
