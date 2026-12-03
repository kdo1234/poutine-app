import { expect, it } from 'vitest'
import { linuxMappedVolume, parseCryptsetupStatus } from './fileVault'

it('reads a mapper name and an active LUKS status', () => {
  expect(linuxMappedVolume('/dev/mapper/cryptroot')).toBe('cryptroot')
  expect(linuxMappedVolume('/dev/sda1')).toBeNull()
  expect(parseCryptsetupStatus('cryptroot is active\ntype: LUKS2')).toEqual({ state: 'on', detail: 'cryptroot is active' })
  expect(parseCryptsetupStatus('cryptroot is inactive')).toMatchObject({ state: 'off' })
})
