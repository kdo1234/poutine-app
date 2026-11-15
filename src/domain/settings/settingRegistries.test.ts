import { afterEach, describe, expect, it } from 'vitest'
import { defaultOllamaBaseUrl } from '../../config/appConfig'
import { appFirstWeekday, setWeekStartOverride } from '../appLocale'
import { weekStartDay } from '../appPreferences'
import { learnDayStartHour, setLearnDayStartHour } from '../learnDayStart'
import { densityForDeviceClass } from '../uiDensity'
import { readSetting } from './readSetting'
import { changeEffects, computedDefaults, normalizers, registerSettingParser } from './settingRegistries'

afterEach(() => {
  setWeekStartOverride(null)
  setLearnDayStartHour(4)
})

describe('settingRegistries', () => {
  it('layout density follows the device class', () => {
    expect(computedDefaults.layoutDensityForDeviceClass?.({ deviceClass: 'iphone' })).toBe(densityForDeviceClass('iphone'))
  })

  it('setWeekStartOverride stores the weekday the table names', () => {
    changeEffects.setWeekStartOverride?.('monday')
    expect(appFirstWeekday()).toBe(weekStartDay('monday'))
  })

  it('registers a parser once', () => {
    registerSettingParser('siblingProbe', () => 'once')
    expect(() => registerSettingParser('siblingProbe', () => 'twice')).toThrow(/registered twice/)
  })

  it('normalizes a plain setting before the type check', () => {
    expect(readSetting({ ollamaBaseUrl: 'http://x:1/' }, 'ollamaBaseUrl')).toBe('http://x:1')
    expect(readSetting({ ollamaBaseUrl: '  ' }, 'ollamaBaseUrl')).toBe(defaultOllamaBaseUrl)
    expect(normalizers.trimmedText?.('  m ')).toBe('m')
    expect(normalizers.trimmedTextOrNull?.('  ')).toBeNull()
    expect(normalizers.positiveEpochMs?.('1700')).toBe(1700)
    expect(normalizers.positiveEpochMs?.('-1')).toBeNull()
    expect(normalizers.positiveEpochMs?.(0)).toBeNull()
    expect(normalizers.connectOriginList?.([
      'http://192.168.1.9/',
      'http://10.0.0.2:11434',
      'http://192.168.1.9',
      'http://127.0.0.1:1',
      'https://example.com',
      'not-a-url',
    ])).toEqual(['http://10.0.0.2:11434', 'http://192.168.1.9'])
    expect(readSetting({ approvedConnectOrigins: 'nope' }, 'approvedConnectOrigins')).toEqual([])
  })

  it('setLearnDayStartHour stores the hour the table names', () => {
    changeEffects.setLearnDayStartHour?.(6)
    expect(learnDayStartHour()).toBe(6)
    changeEffects.setLearnDayStartHour?.(4)
  })
})
