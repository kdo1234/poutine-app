import { fileFallbackSecretOwner, plainSecretHeader, secureStorageStandingWarning, secureStorageWarningPath } from '../fileFallbackSecrets'

/** Marks a secret file written because DPAPI was unavailable. The rest of the file is the secret. */
export const windowsPlainSecretHeader = plainSecretHeader

/** Shown for as long as a secret had to be stored without DPAPI. */
export const windowsSecureStorageWarning =
  'Secure storage is unavailable, so secrets are stored in a file readable only by your user (mode 0600).'

export const windowsSecureStorageWarningPath = secureStorageWarningPath

/** The standing warning, when this profile has stored a secret without DPAPI. */
export const windowsSecureStorageStandingWarning = secureStorageStandingWarning

/**
 * Windows secrets (SEC-4). DPAPI through Electron safeStorage when it is available.
 * Otherwise the same user-data file at mode 0600, plus the standing warning.
 * This is not the Mac Keychain store.
 */
export const windowsSecrets = fileFallbackSecretOwner({
  warning: windowsSecureStorageWarning,
  // best-effort: a DPAPI probe that throws is the plain file, with the warning
  encryptionAvailable: (safeStorage) => safeStorage.isAsyncEncryptionAvailable().catch(() => false),
})
