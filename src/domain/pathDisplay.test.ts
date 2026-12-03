import { describe, expect, it } from 'vitest'
import { displayHostPath, displayVaultPath } from './pathDisplay'
import { noVaultSelectedLabel } from './vaultSelection'

describe('path display', () => {
  it('shows only the vault directory name', () => {
    expect(displayVaultPath('fixtures/poutine')).toBe('poutine')
  })

  it('preserves the no-vault placeholder', () => {
    expect(displayVaultPath(noVaultSelectedLabel)).toBe(noVaultSelectedLabel)
  })

  it('shows a Windows backup path with backslashes and leaves the stored spelling alone', () => {
    const stored = 'C:/Users/example/Backups'
    expect(displayHostPath(stored, 'win32')).toBe('C:\\Users\\example\\Backups')
    expect(displayHostPath(stored, 'posix')).toBe(stored)
    expect(stored).toBe('C:/Users/example/Backups')
  })
})
