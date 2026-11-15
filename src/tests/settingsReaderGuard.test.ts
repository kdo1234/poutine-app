import { describe, expect, it } from 'vitest'
import '../app/appState'
import '../app/syncDeviceIdentity'
import '../platform/vaultIdentity'
import '../domain/ollamaModelSource'
import '../domain/runMcpServers'
import { mayWriteSetting } from '../domain/settings/settingPatch'
import { settingParser } from '../domain/settings/settingRegistries'
import { settingsTable } from '../domain/settings/settingsTable'
import type { CustomSettingValues } from '../domain/settings/settingTypes'
import { directReadsIn, scanDirectReads } from '../../scripts/dev/settings-key-reads.mjs'

describe('settings reader guard', () => {
  it('no code outside the reader reads a settings key directly', () => {
    expect(scanDirectReads().lines).toEqual([])
  })

  it('the scanner finds a planted read', () => {
    expect(directReadsIn('const a = appSettings.theme', ['theme'])).toHaveLength(1)
    expect(directReadsIn('const a = other.theme', ['theme'])).toHaveLength(0)
  })

  it('only these settings may carry a base URL', () => {
    const carriers = Object.values(settingsTable.settings).filter((entry) => /baseurl/i.test(entry.key) || entry.key === 'selectedModel').map((entry) => entry.key).sort()
    expect(carriers, "A setting that carries a base URL widens the CSP allow list candidates: src/domain/contentSecurityPolicy.ts configuredModelHostOrigins and electron/providerRelay.ts configuredProviderBaseUrls read it. Add the key to both walkers' tests first.").toEqual(['ollamaBaseUrl', 'selectedModel'])
  })

  it('every custom setting has a registered parser', () => {
    const customEntries = Object.values(settingsTable.settings).filter((entry) => entry.type === 'custom')
    for (const entry of customEntries) expect(settingParser(entry.parser ?? ''), entry.key).toBeDefined()
    const keys: Record<keyof CustomSettingValues, true> = {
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
    expect(Object.keys(keys).sort()).toEqual(customEntries.map((entry) => entry.key).sort())
  })

  it('settings written by main or Swift are not drawn as writable', () => {
    const locked = Object.values(settingsTable.settings).filter((entry) => entry.writer !== 'renderer').map((entry) => entry.key).sort()
    for (const key of locked) expect(mayWriteSetting(key, 'renderer')).toBe(false)
    expect(locked).toEqual(['approvedConnectOrigins', 'browserExtensionInstalled', 'codingAgentMcpServers', 'customBackupFolderPath', 'lastFocusedWindowId', 'openWindowSessionIds', 'windows'])
  })
})
