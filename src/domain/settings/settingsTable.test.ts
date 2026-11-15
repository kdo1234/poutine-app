import { describe, expect, it } from 'vitest'
import { noticeTimeoutSecondsOptions } from '../appNotices'
import { weekStartOptions } from '../appPreferences'
import '../ollamaModelSource'
import '../runMcpServers'
import { changeEffects, computedDefaults, normalizers, settingParser } from './settingRegistries'
import type { CustomSettingValues } from './settingTypes'
import { settingsTable } from './settingsTable'

// App-owned parsers register from src/app. This file cannot import that layer (domain-not-above).
const domainRegisteredParsers = new Set(['codingAgentMcpServers', 'ipadPowerDim', 'ollamaModelSource'])

describe('settingsTable', () => {
  it('table options equal the exported option arrays', () => {
    expect(settingsTable.settings.weekStart?.options).toEqual([...weekStartOptions])
    expect(settingsTable.settings.noticeTimeoutSeconds?.options).toEqual([...noticeTimeoutSecondsOptions])
  })

  it('every name in the table has code', () => {
    for (const entry of Object.values(settingsTable.settings)) {
      if (entry.computedDefault) expect(Object.hasOwn(computedDefaults, entry.computedDefault)).toBe(true)
      if (entry.normalize) expect(Object.hasOwn(normalizers, entry.normalize)).toBe(true)
      if (entry.ui.onChange) expect(Object.hasOwn(changeEffects, entry.ui.onChange)).toBe(true)
      if (entry.parser && domainRegisteredParsers.has(entry.parser)) expect(settingParser(entry.parser)).toBeDefined()
    }
  })

  it('custom keys equal CustomSettingValues', () => {
    const present: Record<keyof CustomSettingValues, true> = {
      selectedModel: true,
      usageTotals: true,
      ollamaModelSource: true,
      codingAgentMcpServers: true,
      bluetoothDeviceIdentity: true,
      vaults: true,
      lastActiveVaultId: true,
      windows: true,
      ipadPowerDim: true,
    }
    const customKeys = Object.values(settingsTable.settings).filter((entry) => entry.type === 'custom').map((entry) => entry.key)
    expect(Object.keys(present).sort()).toEqual(customKeys.sort())
  })
})
