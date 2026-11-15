import { describe, expect, it } from 'vitest'
import { untrustedSettingsPatchReason } from './settingsTrust'

const current = {
  vaults: { vault_a: { id: 'vault_a', path: '/Users/example/Vault', name: 'Vault' } },
  customBackupFolderPath: '/Users/example/Backups',
}
const trusted = new Set(['/Users/example/Vault', '/Users/example/Chosen'])
const context = { current, isTrustedRoot: (root: string) => trusted.has(root) }

describe('untrustedSettingsPatchReason', () => {
  it('lets ordinary settings, re-keyed registry entries and trusted vault switches through', () => {
    expect(untrustedSettingsPatchReason({ theme: 'dark' }, context)).toBeNull()
    expect(untrustedSettingsPatchReason({ vaults: { vault_stamped: { path: '/Users/example/Vault', name: 'Renamed' } }, lastActiveVaultId: 'vault_stamped' }, context)).toBeNull()
    expect(untrustedSettingsPatchReason({ vaults: { ...current.vaults, vault_c: { path: '/Users/example/Chosen' } }, lastActiveVaultId: 'vault_c' }, context)).toBeNull()
    expect(untrustedSettingsPatchReason({ customBackupFolderPath: '/Users/example/Backups/' }, context)).toBeNull()
  })

  it('refuses a vault path main never trusted, pointing the active vault at one, or moving backups', () => {
    expect(untrustedSettingsPatchReason({ vaults: { evil: { path: '/' } } }, context)).toMatch(/vault chooser/u)
    expect(untrustedSettingsPatchReason({ vaults: { evil: { path: '/Users/example/Vault/../..' } } }, context)).toMatch(/vault chooser/u)
    expect(untrustedSettingsPatchReason({ lastActiveVaultId: 'evil' }, { current: { vaults: { ...current.vaults, evil: { path: '/etc' } } }, isTrustedRoot: context.isTrustedRoot })).toMatch(/active vault/u)
    expect(untrustedSettingsPatchReason({ customBackupFolderPath: '/Volumes/Public' }, context)).toMatch(/backup folder chooser/u)
    expect(untrustedSettingsPatchReason({ customBackupFolderPath: '' }, context)).toMatch(/backup folder chooser/u)
  })

  it('refuses a renderer patch that adds a connect-src host (SEC-1)', () => {
    expect(untrustedSettingsPatchReason({ approvedConnectOrigins: ['http://192.168.1.20:11434'] }, context)).toMatch(/approval prompt/u)
    expect(untrustedSettingsPatchReason({ approvedConnectOrigins: ['http://192.168.1.20:11434'] }, {
      ...context,
      current: { ...current, approvedConnectOrigins: ['http://192.168.1.20:11434'] },
    })).toBeNull()
  })

  describe('the sync device id', () => {
    const withId = { ...context, current: { ...current, bluetoothDeviceIdentity: { deviceId: 'device-a', deviceName: 'Mac' } } }

    it('a patch changing the device id is refused', () => {
      expect(untrustedSettingsPatchReason({ bluetoothDeviceIdentity: { deviceId: 'device-b' } }, withId)).toMatch(/device id/u)
      expect(untrustedSettingsPatchReason({ bluetoothDeviceIdentity: { deviceName: 'Mac' } }, withId)).toMatch(/device id/u)
    })

    it('a patch adding keys and a name passes', () => {
      expect(untrustedSettingsPatchReason({ bluetoothDeviceIdentity: { deviceId: 'device-a', deviceName: 'Renamed', signingPublicKey: 'k' } }, withId)).toBeNull()
    })
  })
})
