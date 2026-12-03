import { expect, it } from 'vitest'
import { bitLockerQueryTimeoutMs, parseBitLockerStatus, windowsBitLockerVolume } from './fileVault'

it('reads the drive letter and a Protection On line', () => {
  expect(bitLockerQueryTimeoutMs).toBe(1500)
  expect(windowsBitLockerVolume('C:\\Users\\example\\vault')).toBe('C:')
  expect(windowsBitLockerVolume('/Users/example/vault')).toBeNull()
  expect(parseBitLockerStatus('Protection Status: Protection On')).toEqual({ state: 'on', detail: 'Protection Status: Protection On' })
})
