import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linuxPlainSecretHeader, linuxSecureStorageWarning, linuxSecureStorageWarningPath } from './secrets'

it('marks a plain secret file and names the keyring warning', () => {
  expect(linuxPlainSecretHeader).toBe('POUTINE-MODE-0600\n')
  expect(linuxSecureStorageWarning).toContain('GNOME Keyring')
  expect(linuxSecureStorageWarningPath('/home/example/.config/Poutine')).toBe(join('/home/example/.config/Poutine', 'secure-storage-warning.txt'))
})
