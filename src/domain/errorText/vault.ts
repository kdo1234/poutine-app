import type { VaultErrorCode } from './errorCodes'

export const vaultErrorText = {
  'vault.missing': "The file or folder isn't there.",
  'vault.permission': "Poutine doesn't have permission to use the file or folder.",
  'vault.disk-full': 'The disk is full.',
  'vault.read-only': 'The disk is read-only.',
  'vault.not-directory': 'A file is where a folder should be.',
  'vault.io': 'The disk reported an error.',
} as const satisfies Record<VaultErrorCode, string>
