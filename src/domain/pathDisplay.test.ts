import { describe, expect, it } from 'vitest'
import { displayVaultPath } from './pathDisplay'
import { noVaultSelectedLabel } from './vaultSelection'

describe('path display', () => {
  it('shows only the vault directory name', () => {
    expect(displayVaultPath('fixtures/poutine')).toBe('poutine')
  })

  it('preserves the no-vault placeholder', () => {
    expect(displayVaultPath(noVaultSelectedLabel)).toBe(noVaultSelectedLabel)
  })
})
