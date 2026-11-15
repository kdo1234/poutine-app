import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoVaultEmptyState } from './NoVaultEmptyState'

function installDesktopHost() {
  const host = {
    createVault: vi.fn(async () => ({ ok: true as const, path: '/Users/me/Documents/Poutine' })),
    defaultNewVaultLocation: vi.fn(async () => ({ path: '/Users/me/Documents/Poutine', why: null })),
  }
  Object.defineProperty(window, 'poutine', { configurable: true, value: host })
  return host
}

describe('NoVaultEmptyState (first run)', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('explains what a vault is and offers Create (default location) and Open', async () => {
    installDesktopHost()
    const runAppCommand = vi.fn()
    render(<NoVaultEmptyState runAppCommand={runAppCommand} />)

    expect(screen.getByRole('region', { name: /no vault open/i })).toBeInTheDocument()
    expect(screen.getByText(/a vault is a folder/i)).toBeInTheDocument()
    expect(await screen.findByText('/Users/me/Documents/Poutine')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^create vault$/i }))
    expect(runAppCommand).toHaveBeenLastCalledWith({ id: 'file.createVault', location: 'default' })

    fireEvent.click(screen.getByRole('button', { name: /choose location/i }))
    expect(runAppCommand).toHaveBeenLastCalledWith({ id: 'file.createVault', location: 'choose' })

    fireEvent.click(screen.getByRole('button', { name: /open existing vault/i }))
    expect(runAppCommand).toHaveBeenLastCalledWith('file.chooseVault')
  })

  it('says why the default vault is in the home folder when iCloud syncs Documents (IN9)', async () => {
    installDesktopHost().defaultNewVaultLocation.mockResolvedValue({ path: '/Users/me/Poutine', why: 'icloud-documents' } as never)
    render(<NoVaultEmptyState runAppCommand={vi.fn()} />)
    expect(await screen.findByText('/Users/me/Poutine')).toBeInTheDocument()
    expect(screen.getByText(/Documents folder syncs with iCloud/u)).toBeInTheDocument()
  })

  it('offers only Open when the host cannot create vaults', () => {
    const runAppCommand = vi.fn()
    render(<NoVaultEmptyState runAppCommand={runAppCommand} />)

    expect(screen.queryByRole('button', { name: /^create vault$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /open existing vault/i })).toBeInTheDocument()
  })
})

describe('NoVaultEmptyState (a vault folder that cannot be opened, SE2/SE3)', () => {
  it.each([
    ['missing', /vault folder not found/i, /locate/i],
    ['permission', /can't open this vault folder/i, /choose folder again/i],
    ['bookmark-stale', /access to this vault folder has expired/i, /choose folder again/i],
    ['io', /couldn't open the vault folder/i, /locate/i],
  ] as const)('a %s folder gets its own copy, its pick action, Remove from List and Try Again', (reason, title, pick) => {
    const runAppCommand = vi.fn()
    const unavailableFolder = { path: '/Volumes/Backup/Work Vault', reason, retry: vi.fn(), forget: vi.fn(async () => undefined) }
    render(<NoVaultEmptyState runAppCommand={runAppCommand} unavailableFolder={unavailableFolder} />)

    expect(screen.getByRole('region', { name: title })).toBeInTheDocument()
    expect(screen.getByText('/Volumes/Backup/Work Vault')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create vault/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/another poutine instance/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: pick }))
    expect(runAppCommand).toHaveBeenLastCalledWith('file.chooseVault')
    fireEvent.click(screen.getByRole('button', { name: /remove from list/i }))
    expect(unavailableFolder.forget).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(unavailableFolder.retry).toHaveBeenCalledTimes(1)
  })
})
