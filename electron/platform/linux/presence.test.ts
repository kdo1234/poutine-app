import { expect, it } from 'vitest'
import { linuxFingerprintReaderFromList, linuxUserPresence } from './presence'

it('uses fprintd only when a reader is listed and does not fall through after cancel', async () => {
  expect(linuxFingerprintReaderFromList({ code: 0, stdout: 'Device: Goodix', stderr: '' })).toBe(true)
  expect(linuxFingerprintReaderFromList({ code: 0, stdout: 'no devices', stderr: '' })).toBe(false)
  const result = await linuxUserPresence(true, {
    fingerprint: async () => false,
    polkit: async () => { throw new Error('polkit') },
  }, 'Unlock')
  expect(result).toEqual({ success: false, reason: 'not-authenticated', method: 'fprintd' })
})
