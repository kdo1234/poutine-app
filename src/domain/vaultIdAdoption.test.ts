import { describe, expect, it } from 'vitest'
import { adoptedVaultSettingsPatch, carryAdoptedVaultSettings, parseVaultIdAdoptionRecord, vaultIdAdoptionFrom, vaultKeyedSettingKeys } from './vaultIdAdoption'

const adoption = { previousVaultId: 'vault_mine', vaultId: 'vault_peer' }
const joined = { kind: 'vault_join', errorCode: 'joined', vaultIdAdoption: adoption }

describe('vault id adoption', () => {
  it('carries every map setting keyed by vault, from the settings table', () => {
    expect(vaultKeyedSettingKeys).toEqual(expect.arrayContaining(['currentUserByVault', 'syncStatusByVault', 'remoteSyncByVault', 'peopleDirectoryConsentByVault']))
    expect(vaultKeyedSettingKeys).not.toContain('lanPeerLastSeen')
  })

  it.each([
    ['a needs_consent vault_join', { ...joined, errorCode: 'needs_consent' }],
    ['another kind', { ...joined, kind: 'sync_complete' }],
    ['a vault that had no id', { ...joined, vaultIdAdoption: { vaultId: 'vault_peer' } }],
    ['the same id', { ...joined, vaultIdAdoption: { previousVaultId: 'vault_peer', vaultId: 'vault_peer' } }],
    ['no adoption', { kind: 'vault_join', errorCode: 'joined' }],
  ])('reports no adoption for %s', (_name, event) => {
    expect(vaultIdAdoptionFrom(event)).toBeNull()
    expect(carryAdoptedVaultSettings(event, async () => { throw new Error('written') })).toBeNull()
  })

  it('moves the previous id\'s entries, keeps an entry already under the adopted id, and changes nothing on a second run', () => {
    const settings: Record<string, unknown> = {
      currentUserByVault: { vault_mine: 'person_kim', vault_other: 'person_b' },
      peopleDirectoryConsentByVault: { vault_mine: 'allowed', vault_peer: 'denied' },
      remoteSyncByVault: { vault_mine: { remoteUrl: 'https://relay.example/v' }, vault_other: { remoteUrl: 'https://relay.example/o' } },
      lanPeerLastSeen: { vault_mine: 'not a vault key' },
    }
    const patch = adoptedVaultSettingsPatch(settings, adoption)
    expect(patch).toEqual({
      currentUserByVault: { vault_peer: 'person_kim', vault_other: 'person_b' },
      peopleDirectoryConsentByVault: { vault_peer: 'denied' },
      // Dropped, never carried: the relay holds the vault under vault_mine and refuses vault_peer.
      remoteSyncByVault: { vault_other: { remoteUrl: 'https://relay.example/o' } },
    })
    expect(adoptedVaultSettingsPatch({ ...settings, ...patch }, adoption)).toEqual({})
  })

  it.each([
    ['in order', '{"adoptions":[{"previousVaultId":"vault_a","vaultId":"vault_b"},{"previousVaultId":"vault_b","vaultId":"vault_c"}]}', [{ previousVaultId: 'vault_a', vaultId: 'vault_b' }, { previousVaultId: 'vault_b', vaultId: 'vault_c' }]],
  ])('reads a device-local adoption record: %s', (_name, text, expected) => {
    expect(parseVaultIdAdoptionRecord(text)).toEqual(expected)
  })

  it.each([
    ['not JSON', '{'],
    ['no list', '{"adoptions":{}}'],
    ['an entry that is no adoption', '{"adoptions":[{"previousVaultId":7,"vaultId":"vault_b"}]}'],
  ])('refuses a record that is %s', (_name, text) => {
    expect(() => parseVaultIdAdoptionRecord(text)).toThrow()
  })
})
