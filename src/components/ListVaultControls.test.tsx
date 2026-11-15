import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ListCreateInVaultButton, VaultFilterField } from './ListVaultControls'

const vaults = [{ vaultId: 'vault_personal', name: 'Personal' }, { vaultId: 'vault_work', name: 'Work' }]

describe('merged list vault controls (M2 step 7)', () => {
  it('filters a merged list to one vault or all', () => {
    const onChange = vi.fn()
    const { rerender } = render(<VaultFilterField vaults={vaults} value="" onChange={onChange} />)
    const field = screen.getByRole('combobox', { name: 'Vault' })
    expect([...field.querySelectorAll('option')].map((option) => option.textContent)).toEqual(['All vaults', 'Personal', 'Work'])
    fireEvent.change(field, { target: { value: 'vault_work' } })
    expect(onChange).toHaveBeenCalledWith('vault_work')
    rerender(<VaultFilterField vaults={vaults.slice(0, 1)} value="" onChange={onChange} />)
    expect(screen.queryByRole('combobox', { name: 'Vault' })).toBeNull()
  })

  it('creates in the filtered vault, in the primary with one vault, and asks when the list is merged', () => {
    const onCreate = vi.fn()
    const { rerender } = render(<ListCreateInVaultButton label="New task" vaults={vaults} primaryVaultId="vault_personal" filterVaultId="vault_work" onCreate={onCreate} />)
    fireEvent.click(screen.getByRole('button', { name: 'New task' }))
    expect(onCreate).toHaveBeenLastCalledWith('vault_work')

    rerender(<ListCreateInVaultButton label="New task" vaults={vaults.slice(0, 1)} primaryVaultId="vault_personal" filterVaultId="" onCreate={onCreate} />)
    fireEvent.click(screen.getByRole('button', { name: 'New task' }))
    expect(onCreate).toHaveBeenLastCalledWith('vault_personal')

    rerender(<ListCreateInVaultButton label="New task" vaults={vaults} primaryVaultId="vault_personal" filterVaultId="" onCreate={onCreate} />)
    fireEvent.click(screen.getByRole('button', { name: 'New task' }))
    expect(onCreate).toHaveBeenCalledTimes(2)
    const menu = screen.getByRole('menu', { name: 'New task in vault' })
    fireEvent.click(screen.getByRole('menuitem', { name: 'In Work' }))
    expect(onCreate).toHaveBeenLastCalledWith('vault_work')
    expect(menu).not.toBeInTheDocument()
  })
})
