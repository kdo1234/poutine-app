import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { VaultChooserSettings } from './VaultChooserSettings'

describe('VaultChooserSettings', () => {
  it('shows the Vault heading and the open-or-create button', () => {
    render(<VaultChooserSettings vaultPath="fixtures/poutine" onChooseVault={vi.fn()} platform={{ isMac: true }} />)
    expect(screen.getByRole('heading', { name: 'Vault', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open or create vault. Current vault: fixtures/poutine' })).toBeInTheDocument()
  })
})
