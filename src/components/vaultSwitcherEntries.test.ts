import { describe, expect, it } from 'vitest'
import { vaultSwitcherEntries } from './vaultSwitcherEntries'

describe('vaultSwitcherEntries', () => {
  const registry = {
    a: { id: 'a', name: 'Alpha', path: '/v/a', lastOpenedAt: '2026-01-01T00:00:00.000Z' },
    b: { id: 'b', name: 'Beta', path: '/v/b', lastOpenedAt: '2026-03-01T00:00:00.000Z' },
    c: { id: 'c', name: 'Gamma', path: '' },
    d: { id: 'd', name: 'Delta', path: '/v/d' },
  }

  it('lists vaults with a path, most recently opened first, and marks the current one', () => {
    const entries = vaultSwitcherEntries(registry, 'a')
    expect(entries.map((entry) => entry.id)).toEqual(['b', 'a', 'd'])
    expect(entries.find((entry) => entry.id === 'a')?.current).toBe(true)
    expect(entries.filter((entry) => entry.current)).toHaveLength(1)
  })
})
