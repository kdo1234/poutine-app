import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { vaultSettingsFileKeys } from '../domain/settings/settingsTable'
import { vaultSettingKeys, vaultSettingValidation } from './vaultSettingKeys.generated'
import { parseVaultSettings, serializeVaultSettings, vaultIdFromSettingsYaml, type VaultSettings } from './vaultSettings'

const wrongTyped: Record<string, string> = {
  format: 'format:\n  - a\nvaultId: vault_a\n',
  createdAt: 'format: poutine.settings.v1\nvaultId: vault_a\ncreatedAt:\n  - a\n',
  name: 'format: poutine.settings.v1\nvaultId: vault_a\nname:\n  - a\n',
  systemPrompt: 'format: poutine.settings.v1\nvaultId: vault_a\nsystemPrompt:\n  - a\n',
  learnCourseChoice: 'format: poutine.settings.v1\nvaultId: vault_a\nlearnCourseChoice:\n  - a\n',
  sharedVault: 'format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: sure\n',
}

describe('vault setting keys', () => {
  it('file order starts with format', () => {
    expect(vaultSettingKeys[0]).toBe('format')
  })

  it("keys equal the table's vault keys in declared order", () => {
    expect([...vaultSettingKeys]).toEqual([...vaultSettingsFileKeys])
  })

  it('every key has a validation', () => {
    const names = ['id', 'instant', 'text', 'enum', 'boolean']
    for (const key of vaultSettingKeys) expect(names, key).toContain(vaultSettingValidation[key].validate)
  })

  it('a wrong-typed value of each key makes parseVaultSettings throw', () => {
    const nonId = vaultSettingKeys.filter((key) => key !== 'vaultId')
    expect(nonId).toHaveLength(6)
    for (const key of nonId) expect(() => parseVaultSettings(wrongTyped[key] ?? ''), key).toThrow(`wrong value for ${key}`)
    expect(() => parseVaultSettings("format: poutine.settings.v1\nvaultId: 'has space'\n")).toThrow('wrong value for vaultId')
  })

  it('a fully populated settings object survives serialize then parse with every key', () => {
    const settings: VaultSettings = {
      systemPrompt: 'prompt',
      currentUserId: 'user',
      vaultId: 'vault_abc',
      createdAt: '2026-01-01T00:00:00.000Z',
      name: 'Work',
      learnCourseChoice: '2026-01-02T00:00:00.000Z course',
      sharedVault: true,
    }
    const yaml = serializeVaultSettings(settings)
    expect(parseVaultSettings(yaml)).toMatchObject({
      systemPrompt: 'prompt',
      vaultId: 'vault_abc',
      createdAt: '2026-01-01T00:00:00.000Z',
      name: 'Work',
      learnCourseChoice: '2026-01-02T00:00:00.000Z course',
      sharedVault: true,
    })
    expect(Object.keys(load(yaml) as object)).toEqual([...vaultSettingKeys])
  })

  it('no default on a wrong type', () => {
    expect(vaultIdFromSettingsYaml('format: poutine.settings.v1\nvaultId: vault_a\nname: Work\n')).toBe('vault_a')
    expect(vaultIdFromSettingsYaml('format: poutine.settings.v1\nvaultId: vault_a\nname: [x]\n')).toBeUndefined()
  })
})
