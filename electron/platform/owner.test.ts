import { expect, it } from 'vitest'
import { featureOwner } from './owner'

it('picks the owner for the desktop and nothing for any other platform', () => {
  expect(featureOwner('win32', { darwin: 'mac', win32: 'windows', linux: 'linux' })).toBe('windows')
  expect(featureOwner('linux', { darwin: 'mac', win32: 'windows', linux: 'linux' })).toBe('linux')
  expect(featureOwner('darwin', { win32: 'windows' })).toBeNull()
})
