import { expect, it } from 'vitest'
import { createSecretStore } from '../../secretStore'
import { macSecrets } from './secrets'

it('keeps Mac secrets on the Keychain store', () => {
  expect(macSecrets.available).toBe(true)
  expect(macSecrets.create).toBe(createSecretStore)
})
