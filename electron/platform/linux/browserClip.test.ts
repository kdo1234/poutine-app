import { expect, it } from 'vitest'
import { defaultBrowserClipPort } from '../../browserClipPort'
import { linuxClipServerPort } from './browserClip'

it('binds the clip port on a normal profile and not on a temporary one', () => {
  expect(linuxClipServerPort({ env: {}, isTemporaryProfile: false })).toBe(defaultBrowserClipPort)
  expect(linuxClipServerPort({ env: {}, isTemporaryProfile: true })).toBeNull()
})
