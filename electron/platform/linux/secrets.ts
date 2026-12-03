import { fileFallbackSecretOwner, plainSecretHeader, secureStorageStandingWarning, secureStorageWarningPath } from '../fileFallbackSecrets'

/** Marks a secret file written because no keyring was available. The rest of the file is the secret. */
export const linuxPlainSecretHeader = plainSecretHeader

/** Shown for as long as a secret had to be stored without a keyring. */
export const linuxSecureStorageWarning =
  'Secure storage is unavailable, so secrets are stored in a file readable only by your user (mode 0600). Install or unlock GNOME Keyring or KWallet to store them in the keyring.'

const keyringBackends = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])

export const linuxSecureStorageWarningPath = secureStorageWarningPath

/** The standing warning, when this profile has stored a secret without a keyring. */
export const linuxSecureStorageStandingWarning = secureStorageStandingWarning

/**
 * Linux secrets (SEC-4). GNOME Keyring or KWallet through Electron safeStorage
 * when that backend is selected. basic_text is refused. Otherwise the mode-0600
 * file plus the standing warning. This is not the Mac Keychain store.
 */
export const linuxSecrets = fileFallbackSecretOwner({
  warning: linuxSecureStorageWarning,
  async encryptionAvailable(safeStorage) {
    // best-effort: a keyring probe that throws is the plain file, with the warning
    const available = await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
    if (!available) return false
    return keyringBackends.has(safeStorage.getSelectedStorageBackend())
  },
})
