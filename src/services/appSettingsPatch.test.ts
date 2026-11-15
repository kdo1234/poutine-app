import { describe, expect, it } from 'vitest'
import { mayWriteEntry, mayWriteSetting, SettingWriteRefused } from '../domain/settings/settingPatch'
import { settingsTable } from '../domain/settings/settingsTable'
import { writeAppSettingsPatch } from './appSettingsPatch'

describe('writeAppSettingsPatch', () => {
  it('refuses a key the table gives to main and still writes a renderer key', async () => {
    expect(mayWriteEntry({ writer: 'main' }, 'renderer')).toBe(false)
    expect(mayWriteSetting('theme', 'renderer')).toBe(true)
    const calls: Record<string, unknown>[] = []
    const writer = {
      writeAppSettings: async (patch: Record<string, unknown>) => { calls.push(patch); return { ok: true as const } },
      writeAppSettingsEntries: async () => ({ ok: true as const }),
    }
    const theme = settingsTable.settings.theme
    if (!theme) throw new Error('theme missing')
    const writable = theme as { writer: string }
    const previous = writable.writer
    writable.writer = 'main'
    try {
      expect(mayWriteSetting('theme', 'renderer')).toBe(false)
      await expect(writeAppSettingsPatch({ theme: 'dark' }, writer)).rejects.toBeInstanceOf(SettingWriteRefused)
    } finally {
      writable.writer = previous
    }
    await writeAppSettingsPatch({ theme: 'dark' }, writer)
    expect(calls).toEqual([{ theme: 'dark' }])
  })

  it('refuses a renderer write of approvedConnectOrigins and does not call the writer', async () => {
    let called = false
    const writer = {
      writeAppSettings: async () => { called = true; return { ok: true as const } },
      writeAppSettingsEntries: async () => ({ ok: true as const }),
    }
    await expect(writeAppSettingsPatch({ approvedConnectOrigins: [] }, writer)).rejects.toBeInstanceOf(SettingWriteRefused)
    expect(called).toBe(false)
  })
})
