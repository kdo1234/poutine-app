import { mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deviceStillKnowsVault, removedRegistryRoots, vaultIndexRootKey } from './vaultIndexRetention'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function scratch() {
  const folder = realpathSync(temp.make('poutine-index-retention-'))
  folders.push(folder)
  return folder
}

describe('which vaults keep their device index rows (READ-6)', () => {
  it('a vault that left the registry is removed; one still listed (under any spelling) is not', () => {
    const base = scratch()
    const a = join(base, 'A')
    const b = join(base, 'B')
    mkdirSync(a)
    mkdirSync(b)
    symlinkSync(b, join(base, 'B-link'))
    expect(removedRegistryRoots([a, b], [join(base, 'B-link')])).toEqual([a])
    expect(removedRegistryRoots([a, `${b}/`], [a, b])).toEqual([])
    // A deleted vault folder is still named by its path.
    expect(removedRegistryRoots([join(base, 'Gone')], [])).toEqual([join(base, 'Gone')])
  })

  it('a vault is still known while the registry lists it or a window mounts it: a mere unmount keeps its rows', () => {
    const base = scratch()
    const a = join(base, 'A')
    mkdirSync(a)
    expect(deviceStillKnowsVault(a, { registryRoots: [a], mountedRoots: [] })).toBe(true)
    expect(deviceStillKnowsVault(a, { registryRoots: [], mountedRoots: [a] })).toBe(true)
    expect(deviceStillKnowsVault(a, { registryRoots: [], mountedRoots: [] })).toBe(false)
    expect(vaultIndexRootKey(`${a}/`)).toBe(a)
  })
})
