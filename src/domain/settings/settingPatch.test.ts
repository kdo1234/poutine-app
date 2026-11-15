import { describe, expect, it } from 'vitest'
import { mayWriteEntry, mayWriteSetting, nonRendererKeysIn, settingEntriesChange, settingPatch, settingRemovalPatch, SettingWriteRefused, withoutNonRendererKeys } from './settingPatch'
import { settingsTable } from './settingsTable'

describe('settingPatch', () => {
  it('clamps a whole value and refuses one the type cannot hold', () => {
    expect(settingPatch('fontScalePercent', 99)).toEqual({ fontScalePercent: 50 })
    expect(() => settingPatch('theme', 'blue' as never)).toThrow(SettingWriteRefused)
  })

  it('refuses a whole key and a map entry that does not fit', () => {
    expect(() => settingEntriesChange('theme', {})).toThrow(SettingWriteRefused)
    expect(() => settingEntriesChange('lanPeerLastSeen', { set: { a: '' } })).toThrow(SettingWriteRefused)
  })

  it('refuses renderer and main writes of main and native entries', () => {
    expect(mayWriteEntry({ writer: 'renderer' }, 'renderer')).toBe(true)
    expect(mayWriteEntry({ writer: 'main' }, 'renderer')).toBe(false)
    expect(mayWriteEntry({ writer: 'main' }, 'main')).toBe(true)
    expect(mayWriteEntry({ writer: 'native' }, 'renderer')).toBe(false)
    expect(mayWriteEntry({ writer: 'native' }, 'main')).toBe(false)
    const keys = Object.keys(settingsTable.settings)
    let seen = 0
    for (const key of keys) {
      seen += 1
      const writer = settingsTable.settings[key]?.writer
      if (writer === 'main' || writer === 'native') expect(mayWriteSetting(key, 'renderer')).toBe(false)
      if (writer === 'native') expect(mayWriteSetting(key, 'main')).toBe(false)
    }
    expect(seen).toBe(keys.length)
    expect(keys.length).toBeGreaterThan(0)
  })

  it('names the keys a renderer must not write', () => {
    expect(nonRendererKeysIn({ approvedConnectOrigins: [], theme: 'dark', customBackupFolderPath: 'x' })).toEqual(['approvedConnectOrigins', 'customBackupFolderPath'])
  })

  it('removes a removable main key and refuses the others', () => {
    expect(settingRemovalPatch('customBackupFolderPath', 'main')).toEqual({ customBackupFolderPath: null })
    expect(() => settingRemovalPatch('theme')).toThrow(SettingWriteRefused)
    expect(() => settingRemovalPatch('customBackupFolderPath')).toThrow(SettingWriteRefused)
  })

  it('drops keys the table gives to main or Swift and keeps keys it does not name', () => {
    expect(withoutNonRendererKeys({ a: 1, b: 2, c: 3 }, { a: { writer: 'renderer' }, b: { writer: 'main' }, c: { writer: 'native' } })).toEqual({ a: 1 })
    expect(withoutNonRendererKeys({ a: 1, b: 2, c: 3 }, {})).toEqual({ a: 1, b: 2, c: 3 })
  })
})
