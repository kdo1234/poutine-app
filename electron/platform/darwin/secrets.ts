import { createSecretStore } from '../../secretStore'

export type SecretOwner = {
  available: boolean
  create: typeof createSecretStore
}

/** Mac secrets stay Electron safeStorage (Keychain). */
export const macSecrets: SecretOwner = {
  available: true,
  create: createSecretStore,
}
