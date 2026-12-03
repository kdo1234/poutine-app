import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { WindowVaultAccess } from './windowVaultAccess'

/** The spelling WindowVaultAccess stores: resolve, then one slash form. */
function vaultRoot(path: string) {
  return canonicalVaultRoot(resolve(path))
}

describe('WindowVaultAccess (SEC-1)', () => {
  it('keeps a vault open for a window until its last watch is let go, whatever the order', () => {
    const access = new WindowVaultAccess()
    // A mounted runtime torn down while the next one boots: watch, watch, then the first unwatch.
    access.mount('/vaults/Work', 1)
    access.mount('/vaults/Work/', 1)
    access.unmount('/vaults/Work', 1)
    expect(access.stillHolds('/vaults/Work', 1)).toBe(true)
    expect(access.subscriberIds('/vaults/Work')).toEqual([1])
    access.unmount('/vaults/Work', 1)
    expect(access.stillHolds('/vaults/Work', 1)).toBe(false)
    expect(access.subscriberIds('/vaults/Work')).toEqual([])
    // An unwatch with no watch is a no-op, never negative.
    access.unmount('/vaults/Work', 1)
    access.mount('/vaults/Work', 1)
    expect(access.subscriberIds('/vaults/Work')).toEqual([1])
  })

  it('is per window, and a closed window loses every vault it held', () => {
    const access = new WindowVaultAccess()
    access.mount('/vaults/A', 1)
    access.mount('/vaults/A', 1)
    access.mount('/vaults/A', 2)
    access.mount('/vaults/B', 1)
    expect(access.rootsForSubscriber(1).sort()).toEqual([vaultRoot('/vaults/A'), vaultRoot('/vaults/B')].sort())
    access.unmountSubscriber(1)
    expect(access.subscriberIds('/vaults/A')).toEqual([2])
    expect(access.subscriberIds('/vaults/B')).toEqual([])
    expect(access.rootsForSubscriber(1)).toEqual([])
  })

  it('reads a window\'s vault ids once, and again after that window opens or closes a vault (open.link)', async () => {
    const access = new WindowVaultAccess()
    const loads: string[][] = []
    const load = async (roots: string[]) => {
      loads.push(roots)
      return new Set(roots.map((root) => `id:${root}`))
    }
    access.mount('/vaults/Work', 1)
    expect((await access.openedVaultIds(1, load)).has(`id:${vaultRoot('/vaults/Work')}`)).toBe(true)
    await access.openedVaultIds(1, load)
    await access.openedVaultIds(2, load)
    expect(loads.length).toBe(2)

    access.mount('/vaults/Home', 1)
    expect((await access.openedVaultIds(1, load)).has(`id:${vaultRoot('/vaults/Home')}`)).toBe(true)
    expect(loads.length).toBe(3)
    access.unmount('/vaults/Home', 1)
    await access.openedVaultIds(1, load)
    access.unmountSubscriber(1)
    expect([...(await access.openedVaultIds(1, load))]).toEqual([])
    expect(loads.length).toBe(5)
  })

  it('does not keep a failed read', async () => {
    const access = new WindowVaultAccess()
    await expect(access.openedVaultIds(1, async () => { throw new Error('settings unreadable') })).rejects.toThrow('settings unreadable')
    await expect(access.openedVaultIds(1, async () => new Set(['id']))).resolves.toEqual(new Set(['id']))
  })
})
