import { describe, expect, it } from 'vitest'
import { catalogModelRoles } from '../../config/appConfig'
import { densityForDeviceClass } from '../uiDensity'
import { checkSettingValue, readRawSetting, readSetting, readSettingChecked, settingFromRaw } from './readSetting'
import type { SettingKey } from './settingTypes'
import type { SettingEntry } from './settingsTable'

function entry(partial: Partial<SettingEntry> & Pick<SettingEntry, 'key' | 'type'>): SettingEntry {
  return {
    area: 'test',
    store: 'app',
    default: null,
    options: null,
    optionLabels: null,
    optionAriaLabels: null,
    min: null,
    max: null,
    clamp: false,
    nullable: false,
    itemType: null,
    mapKey: null,
    valueType: null,
    entryRequires: [],
    computedDefault: null,
    normalize: null,
    parser: null,
    writer: 'renderer',
    platforms: [],
    owner: null,
    writeMode: 'whole',
    removable: false,
    shellState: false,
    native: false,
    ui: { label: null, ariaLabel: null, help: null, className: null, group: null, control: null, labelFrom: null, order: null, onChange: null, beforeSet: null },
    ...partial,
  }
}

describe('readSetting', () => {
  it('a missing value is the default with no problem', () => {
    expect(readSettingChecked({}, 'autoLanSyncEnabled')).toEqual({ value: true, problem: null })
    expect(readSettingChecked({}, 'theme')).toEqual({ value: 'system', problem: null })
    expect(readSettingChecked({}, 'fontScalePercent')).toEqual({ value: 0, problem: null })
    expect(readSettingChecked({}, 'lanPeerLastSeen')).toEqual({ value: {}, problem: null })
  })

  it('a wrong type is the default and a problem', () => {
    expect(readSettingChecked({ theme: 3 }, 'theme')).toEqual({ value: 'system', problem: 'unknown-option' })
    expect(readSettingChecked({ autoLanSyncEnabled: 'no' }, 'autoLanSyncEnabled')).toEqual({ value: true, problem: 'wrong-type' })
  })

  it('clamps fontScalePercent', () => {
    expect(readSetting({ fontScalePercent: 80.4 }, 'fontScalePercent')).toBe(50)
    expect(readSetting({ fontScalePercent: -99 }, 'fontScalePercent')).toBe(-30)
    expect(readSetting({ fontScalePercent: 12.6 }, 'fontScalePercent')).toBe(13)
    expect(readSetting({ fontScalePercent: 'x' }, 'fontScalePercent')).toBe(0)
  })

  it('uses the device default for a bad layout density', () => {
    expect(readSetting({ layoutDensity: 'x' }, 'layoutDensity', { deviceClass: 'iphone' })).toBe(densityForDeviceClass('iphone'))
  })

  it('drops blank map ids and values that do not fit', () => {
    expect(readSetting({ lanPeerLastSeen: { a: 'x', ' ': 'y', b: '' } }, 'lanPeerLastSeen')).toEqual({ a: 'x' })
    expect(readSetting({
      autoLanSyncLastRunByDevice: { a: '2020-01-01T00:00:00.000Z', b: 'not a date' },
    }, 'autoLanSyncLastRunByDevice')).toEqual({ a: '2020-01-01T00:00:00.000Z' })
    expect(readSetting({
      lanSyncEvents: { good: { kind: 'sync' }, bad: { kind: 1 }, bare: {} },
    }, 'lanSyncEvents')).toEqual({ good: { kind: 'sync' } })
  })

  it('keeps an own __proto__ key as a plain entry', () => {
    const value = readSetting({ lanPeerLastSeen: { ['__proto__']: 'ok' } }, 'lanPeerLastSeen')
    expect(Object.hasOwn(value, '__proto__')).toBe(true)
    expect(value['__proto__']).toBe('ok')
  })

  it('treats null of a non-nullable key as the wrong type', () => {
    expect(readSettingChecked({ autoLanSyncEnabled: null }, 'autoLanSyncEnabled')).toEqual({ value: true, problem: 'wrong-type' })
  })

  it('drops blank strings from a text list', () => {
    const list = entry({ key: 'tags', type: 'list', itemType: 'text', default: [] })
    expect(checkSettingValue(list, ['a', '', '  ', 'b'])).toEqual({ value: ['a', 'b'], problem: null })
  })

  it('reads a platform-limited setting as its default off that platform', () => {
    const limited = entry({ key: 'demo', type: 'text', default: 'd', platforms: ['desktop'] })
    expect(checkSettingValue(limited, 'stored', { deviceClass: 'iphone' })).toEqual({ value: 'd', problem: null })
    expect(checkSettingValue(limited, 'stored', { deviceClass: 'mac' })).toEqual({ value: 'stored', problem: null })
  })

  it('reads theme from a missing snapshot', () => {
    expect(readSetting(undefined, 'theme')).toBe('system')
  })

  it('keeps a stored embedding model and uses the catalog when the value is not text', () => {
    expect(readSetting({ embeddingModel: '' }, 'embeddingModel')).toBe('')
    expect(readSetting({ embeddingModel: 5 }, 'embeddingModel')).toBe(catalogModelRoles.embedding)
    expect(readSetting({ embeddingModel: '  m ' }, 'embeddingModel')).toBe('m')
  })

  it('keeps a desktop transcript backend and reads apple-speech on iPhone or for an unknown value', () => {
    expect(settingFromRaw('transcriptBackend', 'whisper-cpp', { deviceClass: 'mac' })).toBe('whisper-cpp')
    expect(settingFromRaw('transcriptBackend', 'whisper-cpp', { deviceClass: 'iphone' })).toBe('apple-speech')
    expect(settingFromRaw('transcriptBackend', 'bogus', { deviceClass: 'mac' })).toBe('apple-speech')
  })

  it('keeps a known lock timeout and falls back to onRestart', () => {
    expect(settingFromRaw('lockTimeout', '1min')).toBe('1min')
    expect(settingFromRaw('lockTimeout', 'x')).toBe('onRestart')
  })

  it('keeps a whole learn-day hour in range and uses 4 otherwise', () => {
    expect(settingFromRaw('learnDayStartHour', 4.5)).toBe(4)
    expect(settingFromRaw('learnDayStartHour', 24)).toBe(4)
    expect(settingFromRaw('learnDayStartHour', -1)).toBe(4)
    expect(settingFromRaw('learnDayStartHour', '3')).toBe(4)
    expect(settingFromRaw('learnDayStartHour', 0)).toBe(0)
    expect(settingFromRaw('learnDayStartHour', 23)).toBe(23)
  })

  it('keeps lan Ollama off on iPhone and reads the default on a Mac', () => {
    expect(readSetting({ lanOllamaEnabled: false }, 'lanOllamaEnabled', { deviceClass: 'iphone' })).toBe(false)
    expect(readSetting({ lanOllamaEnabled: false }, 'lanOllamaEnabled', { deviceClass: 'mac' })).toBe(true)
  })

  it('trims a remote embedding consent host and drops a blank one', () => {
    expect(readSetting({ remoteEmbeddingConsentHost: '  h:1 ' }, 'remoteEmbeddingConsentHost')).toBe('h:1')
    expect(readSetting({ remoteEmbeddingConsentHost: ' ' }, 'remoteEmbeddingConsentHost')).toBeNull()
  })

  it('keeps string origins in a people-directory consent list', () => {
    expect(readSetting({ peopleDirectoryConsentByVault: { v: ['a', 3] } }, 'peopleDirectoryConsentByVault')).toEqual({ v: ['a'] })
  })

  it('reads a positive git backup snooze instant', () => {
    expect(settingFromRaw('gitBackupSnoozedUntil', '1700')).toBe(1700)
  })

  it('readRawSetting returns the stored value and throws on an unknown key', () => {
    expect(readRawSetting({ theme: 'dark' }, 'theme')).toBe('dark')
    expect(readRawSetting({}, 'theme')).toBeUndefined()
    expect(() => readRawSetting({}, 'not-a-setting' as SettingKey)).toThrow('Unknown setting "not-a-setting".')
  })

  it('reads ipadPowerDim defaults on iPad', () => {
    expect(readSetting({ ipadPowerDim: {} }, 'ipadPowerDim', { deviceClass: 'ipad' })).toEqual({ enabled: false, pauseWhileDrawingOrRecording: true })
    expect(readSetting({ ipadPowerDim: { enabled: true } }, 'ipadPowerDim', { deviceClass: 'ipad' })).toEqual({ enabled: true, pauseWhileDrawingOrRecording: true })
  })
})
