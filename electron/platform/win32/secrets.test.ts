import { join } from 'node:path'
import { expect, it } from 'vitest'
import { windowsPlainSecretHeader, windowsSecureStorageWarning, windowsSecureStorageWarningPath } from './secrets'

it('marks a plain secret file and names the DPAPI warning', () => {
  expect(windowsPlainSecretHeader).toBe('POUTINE-MODE-0600\n')
  expect(windowsSecureStorageWarning).toContain('mode 0600')
  expect(windowsSecureStorageWarningPath('C:\\Users\\example\\AppData\\Roaming\\Poutine')).toBe(join('C:\\Users\\example\\AppData\\Roaming\\Poutine', 'secure-storage-warning.txt'))
})
