import { describe, expect, it } from 'vitest'
import { parseVaultIdFromSettingsYaml, parseVaultSettings, settingsYamlUnreadable, sharedVaultFromSettingsYaml } from './vaultSettingsRead'

const readable = 'format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: true\n'

describe('vault settings read', () => {
  it('reads the id and the shared flag, and refuses a file it cannot use', () => {
    expect(parseVaultSettings(readable)).toMatchObject({ vaultId: 'vault_a', sharedVault: true, currentUserId: '' })
    expect(parseVaultIdFromSettingsYaml(readable)).toBe('vault_a')
    expect(sharedVaultFromSettingsYaml(readable)).toBe(true)
    expect(settingsYamlUnreadable(readable)).toBe(false)

    expect(parseVaultIdFromSettingsYaml('')).toBe('')
    expect(settingsYamlUnreadable('')).toBe(false)
    expect(sharedVaultFromSettingsYaml('format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: false\n')).toBe(false)

    const refused = 'format: poutine.settings.v1\nvaultId: vault_a\nname: *nothing\n'
    expect(settingsYamlUnreadable(refused)).toBe(true)
    expect(parseVaultIdFromSettingsYaml(refused)).toBe('')
    expect(sharedVaultFromSettingsYaml(refused)).toBe(false)
    expect(parseVaultIdFromSettingsYaml('format: poutine.settings.v1\nbase: &b vault_own\nvaultId: *b\n')).toBe('vault_own')
  })
})
