import { afterEach, describe, expect, it } from 'vitest'
import { bindRoutinePanelVault, routinePanelVaultBinding } from './routinePanelVaults'

describe('routinePanelVaults', () => {
  afterEach(() => bindRoutinePanelVault('routine_a', undefined))
  it('a bound routine reads its binding, an unbound one none', () => {
    const write = () => 'missing' as const
    bindRoutinePanelVault('routine_a', 'vault_two', write)
    expect(routinePanelVaultBinding('routine_a')).toEqual({ vaultId: 'vault_two', write })
    bindRoutinePanelVault('routine_a', undefined)
    expect(routinePanelVaultBinding('routine_a')).toBeUndefined()
    expect(routinePanelVaultBinding('routine_never')).toBeUndefined()
  })
})
