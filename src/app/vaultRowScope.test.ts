// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { DockListItem } from './types'
import { createVaultRowScope, singleVaultRowScope, vaultBadgeFor, withVaultLabels } from './vaultRowScope'

function item(id: string): DockListItem {
  return { id, title: id, kind: 'task', selected: true, metaItems: [{ id: 'due', label: 'Due today' }], onClick: vi.fn(), onOpenWithMode: vi.fn() }
}

describe('vault row scope (M2 merged lists)', () => {
  const vaults = [
    { vaultId: 'vault_personal', name: 'Personal' },
    { vaultId: 'vault_work', name: 'work' },
  ]

  it('leaves rows untouched while one vault is mounted (single-vault lists stay identical)', () => {
    const row = item('task_a')
    expect(singleVaultRowScope.scopeItem('vault_personal', row)).toBe(row)
    expect(createVaultRowScope({ vaults: vaults.slice(0, 1), primaryVaultId: 'vault_personal', openInVault: vi.fn() }).scopeItem(undefined, row)).toBe(row)
  })

  it('badges every row with its vault and routes a foreign row through openInVault', () => {
    const openInVault = vi.fn()
    const scope = createVaultRowScope({ vaults, primaryVaultId: 'vault_personal', openInVault })

    const own = scope.scopeItem(undefined, item('task_own'))
    expect(own.metaItems?.map((meta) => meta.id)).toEqual(['due', 'vault'])
    expect(own.metaItems?.at(-1)).toMatchObject({ label: 'Personal', ariaLabel: 'Vault: Personal' })
    expect(own.foreignVault).toBeUndefined()
    own.onClick()
    expect(openInVault).not.toHaveBeenCalled()

    const foreign = scope.scopeItem('vault_work', item('task_work'))
    expect(foreign.metaItems?.at(-1)).toMatchObject({ label: 'work' })
    expect(foreign.foreignVault).toBe(true)
    expect(foreign.selected).toBe(false)
    foreign.onClick()
    foreign.onOpenWithMode?.('new-group')
    expect(openInVault.mock.calls).toEqual([
      ['vault_work', { kind: 'task', id: 'task_work' }],
      ['vault_work', { kind: 'task', id: 'task_work', mode: 'new-group' }],
    ])
  })

  it('gives each vault a stable badge: initial and one of the chart colours', () => {
    const badge = vaultBadgeFor('vault_work', 'work')
    expect(badge).toEqual(vaultBadgeFor('vault_work', 'work'))
    expect(badge.initial).toBe('W')
    expect(badge.colorIndex).toBeGreaterThanOrEqual(1)
    expect(badge.colorIndex).toBeLessThanOrEqual(6)
  })

  it('labels merged palette rows with their vault only while several vaults are mounted', () => {
    const rows = [{ id: 'task_a', vaultId: 'vault_work' }, { id: 'task_b' }]
    expect(withVaultLabels(rows, vaults.slice(0, 1))).toBe(rows)
    expect(withVaultLabels(rows, vaults)).toEqual([{ id: 'task_a', vaultId: 'vault_work', vaultName: 'work' }, { id: 'task_b' }])
  })
})
