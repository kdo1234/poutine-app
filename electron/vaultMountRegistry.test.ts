import { describe, expect, it } from 'vitest'
import { VaultMountRegistry, vaultMountKey } from './vaultMountRegistry'

describe('VaultMountRegistry (the vaults each window mounted; no file watcher, STORE-9)', () => {
  it('keeps a vault mounted until its last window lets go', () => {
    const registry = new VaultMountRegistry()
    const root = vaultMountKey('/vaults/a')
    expect(registry.mount('/vaults/a', 1)).toEqual({ created: true, subscriberCount: 1 })
    expect(registry.mount('/vaults/a/', 2)).toEqual({ created: false, subscriberCount: 2 })
    expect(registry.roots()).toEqual([root])
    expect(registry.unmount('/vaults/a', 1)).toEqual({ stopped: false, subscriberCount: 1 })
    expect(registry.unmount('/vaults/a', 2)).toEqual({ stopped: true, subscriberCount: 0 })
    expect(registry.roots()).toEqual([])
    expect(registry.unmount('/vaults/a', 2)).toEqual({ stopped: false, subscriberCount: 0 })
  })

  it('lets go of every vault of a closed window, reporting the ones it was the last on', () => {
    const registry = new VaultMountRegistry()
    const a = vaultMountKey('/vaults/a')
    const b = vaultMountKey('/vaults/b')
    registry.mount('/vaults/a', 1)
    registry.mount('/vaults/b', 1)
    registry.mount('/vaults/b', 2)
    expect(registry.rootsForSubscriber(1)).toEqual([a, b])
    expect(registry.unmountSubscriber(1)).toEqual([a])
    expect(registry.has('/vaults/b')).toBe(true)
    expect(registry.subscriberIds('/vaults/b')).toEqual([2])
  })
})
