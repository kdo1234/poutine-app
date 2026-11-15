import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { utilityPanelVaultLabel } from '../domain/workspacePanelChrome'
import { useVaultWindowTitle, vaultWindowTitle } from './useVaultWindowTitle'

describe('vault name in the window title', () => {
  it('names the open vault', () => {
    expect(vaultWindowTitle('Family')).toBe('Family — Poutine')
    expect(vaultWindowTitle('  ')).toBe('Poutine')
  })

  it('counts the vaults mounted beside the primary (M2)', () => {
    expect(vaultWindowTitle('Family', 1)).toBe('Family +1 — Poutine')
    expect(vaultWindowTitle('Family', 2)).toBe('Family +2 — Poutine')
    expect(vaultWindowTitle('Family', 0)).toBe('Family — Poutine')
  })

  it('keeps document.title (the Electron window title) in step with the open vault', () => {
    const { rerender } = renderHook(({ name }) => useVaultWindowTitle(name), { initialProps: { name: 'Work' } })
    expect(document.title).toBe('Work — Poutine')
    rerender({ name: 'Family' })
    expect(document.title).toBe('Family — Poutine')
  })
})

describe('vault name in vault-scoped panel headers', () => {
  it('labels vault-scoped utility panels with the vault name', () => {
    expect(utilityPanelVaultLabel('lan-sync', 'Family')).toBe('Family')
    expect(utilityPanelVaultLabel('history', 'Family')).toBe('Family')
    expect(utilityPanelVaultLabel('files', 'Family')).toBe('Family')
  })

  it('leaves app-wide panels and unknown vaults alone', () => {
    expect(utilityPanelVaultLabel('model-info', 'Family')).toBeUndefined()
    expect(utilityPanelVaultLabel('lan-sync', '')).toBeUndefined()
  })
})
