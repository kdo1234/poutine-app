import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { VaultSwitcher } from './VaultSwitcher'
import { vaultSwitcherEntries } from './vaultSwitcherEntries'

const registry = {
  v1: { id: 'v1', name: 'Work', path: '/vaults/work', lastOpenedAt: '2026-09-20T10:00:00Z' },
  v2: { id: 'v2', name: 'Family', path: '/vaults/family', lastOpenedAt: '2026-09-25T10:00:00Z' },
  v3: { id: 'v3', name: '', path: '/vaults/old-notes' },
}

describe('vaultSwitcherEntries', () => {
  it('lists known vaults most recently opened first, marking the current one', () => {
    expect(vaultSwitcherEntries(registry, 'v1')).toEqual([
      { id: 'v2', name: 'Family', path: '/vaults/family', current: false },
      { id: 'v1', name: 'Work', path: '/vaults/work', current: true },
      { id: 'v3', name: 'old-notes', path: '/vaults/old-notes', current: false },
    ])
  })
})

describe('VaultSwitcher', () => {
  it('shows the current vault name and switches to another known vault', () => {
    const onOpenVault = vi.fn()
    render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={onOpenVault} onChooseVault={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Switch vault (current: Work)' }))
    const menu = screen.getByRole('menu', { name: 'Vaults' })
    expect(menu.textContent).toContain('Family')
    fireEvent.click(screen.getByRole('menuitem', { name: /Family/ }))
    expect(onOpenVault).toHaveBeenCalledWith('/vaults/family')
    expect(screen.queryByRole('menu', { name: 'Vaults' })).toBeNull()
  })

  it('does nothing when the current vault is picked, and can open another vault', () => {
    const onOpenVault = vi.fn()
    const onChooseVault = vi.fn()
    render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={onOpenVault} onChooseVault={onChooseVault} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Work/ }))
    expect(onOpenVault).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Open another vault/ }))
    expect(onChooseVault).toHaveBeenCalled()
  })

  it('reveals the open vault in Finder when the host can', () => {
    const onRevealVault = vi.fn()
    const { rerender } = render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={vi.fn()} onChooseVault={vi.fn()} onRevealVault={onRevealVault} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Reveal in Finder/ }))
    expect(onRevealVault).toHaveBeenCalled()
    rerender(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={vi.fn()} onChooseVault={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    expect(screen.queryByRole('menuitem', { name: /Reveal in Finder/ })).toBeNull()
  })

  it('names Explorer on Windows', () => {
    render(
      <DeviceClassContext.Provider value="windows">
        <VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={vi.fn()} onChooseVault={vi.fn()} onRevealVault={vi.fn()} />
      </DeviceClassContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    expect(screen.getByRole('menuitem', { name: 'Reveal in Explorer' }).textContent).toBe('Reveal in Explorer')
    expect(screen.queryByRole('menuitem', { name: /Finder/ })).toBeNull()
  })

  it('closes on Escape', () => {
    render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={vi.fn()} onChooseVault={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Vaults' })).toBeNull()
  })
})

describe('VaultSwitcher mounting (M2)', () => {
  function mounting() {
    return { mountedIds: ['v2'], onMount: vi.fn(), onUnmount: vi.fn(), onMakePrimary: vi.fn(), onChooseAndMount: vi.fn() }
  }

  it('shows the mounted count and brings a mounted vault forward instead of switching away', () => {
    const onOpenVault = vi.fn()
    const mount = mounting()
    render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={onOpenVault} onChooseVault={vi.fn()} mounting={mount} />)
    const button = screen.getByRole('button', { name: 'Switch vault (current: Work)' })
    expect(button.textContent).toContain('+1')
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Family/ }))
    expect(mount.onMakePrimary).toHaveBeenCalledWith('v2')
    expect(onOpenVault).not.toHaveBeenCalled()
  })

  it('mounts a known vault beside the open one, unmounts a mounted one, and mounts from the chooser', () => {
    const mount = mounting()
    render(<VaultSwitcher vaultRegistry={registry} currentVaultId="v1" currentVaultName="Work" onOpenVault={vi.fn()} onChooseVault={vi.fn()} mounting={mount} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    expect(screen.queryByRole('menuitem', { name: 'Mount “Family” beside' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mount “old-notes” beside' }))
    expect(mount.onMount).toHaveBeenCalledWith('/vaults/old-notes')
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unmount “Family”' }))
    expect(mount.onUnmount).toHaveBeenCalledWith('v2')
    fireEvent.click(screen.getByRole('button', { name: /Switch vault/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mount another vault…' }))
    expect(mount.onChooseAndMount).toHaveBeenCalled()
  })
})
