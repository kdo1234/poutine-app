import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertOfflineVendorCache, missingPyodideCache, offlinePackageArgs, simulatorDerivedDataPath, vendorCachePrepCommands } from './lib/offline-vendor-check.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const roots = []
function fixture() {
  const root = temp.make('offline-vendor-')
  roots.push(root)
  return root
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

function fillCache(root, { skip = [] } = {}) {
  const dir = join(root, 'public', 'pyodide')
  mkdirSync(dir, { recursive: true })
  const names = ['pyodide.mjs', 'pyodide.js', 'pyodide.asm.wasm', 'pyodide.asm.mjs', 'python_stdlib.zip', 'numpy-1.whl']
  for (const name of names) if (!skip.includes(name)) writeFileSync(join(dir, name), 'x')
  writeFileSync(join(dir, 'pyodide-lock.json'), JSON.stringify({ packages: { numpy: { file_name: 'numpy-1.whl' } } }))
}

describe('offline vendor cache check', () => {
  it('passes when every cached file is present', () => {
    const root = fixture()
    fillCache(root)
    expect(missingPyodideCache(root)).toEqual([])
    expect(() => assertOfflineVendorCache(root)).not.toThrow()
  })

  it('names the missing files and the command that fills them', () => {
    const root = fixture()
    fillCache(root, { skip: ['pyodide.asm.wasm', 'numpy-1.whl'] })
    expect(missingPyodideCache(root)).toEqual(['public/pyodide/pyodide.asm.wasm', 'public/pyodide/numpy-1.whl'])
    expect(() => assertOfflineVendorCache(root)).toThrow(/pyodide\.asm\.wasm.*npm run learn:vendor/)
  })

  it('fails with an empty cache', () => {
    expect(() => assertOfflineVendorCache(fixture())).toThrow(/public\/pyodide\/pyodide-lock\.json/)
  })

  it('turns package resolution off only when SourcePackages exist', () => {
    const root = fixture()
    expect(offlinePackageArgs(root, 'derived')).toEqual([])
    mkdirSync(join(root, 'derived', 'SourcePackages'), { recursive: true })
    expect(offlinePackageArgs(root, 'derived')).toContain('-disableAutomaticPackageResolution')
  })

  it('reads an absolute DerivedData path as given', () => {
    const root = fixture()
    const derived = fixture()
    mkdirSync(join(derived, 'SourcePackages'))
    expect(offlinePackageArgs(root, derived)).toContain('-disableAutomaticPackageResolution')
  })

  it('clones the main checkout\'s Pyodide cache and SourcePackages into a snapshot that lacks them', () => {
    const main = fixture()
    const snapshot = fixture()
    fillCache(main)
    mkdirSync(join(main, simulatorDerivedDataPath, 'SourcePackages'), { recursive: true })
    const derived = join(fixture(), 'simulator-build-check')
    expect(vendorCachePrepCommands({ root: snapshot, derivedDataPath: derived, vendorRoot: main })).toEqual([
      ['cp', ['-c', '-R', join(main, 'public', 'pyodide'), join(snapshot, 'public', 'pyodide')]],
      ['mkdir', ['-p', derived]],
      ['cp', ['-c', '-R', join(main, simulatorDerivedDataPath, 'SourcePackages'), join(derived, 'SourcePackages')]],
    ])
    // Nothing is replaced: a present cache, an incomplete main cache, or the main checkout itself.
    fillCache(snapshot)
    mkdirSync(join(derived, 'SourcePackages'), { recursive: true })
    expect(vendorCachePrepCommands({ root: snapshot, derivedDataPath: derived, vendorRoot: main })).toEqual([])
    const partial = fixture()
    fillCache(partial, { skip: ['pyodide.asm.wasm'] })
    expect(vendorCachePrepCommands({ root: fixture(), derivedDataPath: 'd', vendorRoot: partial })).toEqual([])
    expect(vendorCachePrepCommands({ root: main, derivedDataPath: 'd', vendorRoot: main })).toEqual([])
    expect(vendorCachePrepCommands({ root: snapshot, derivedDataPath: 'd', vendorRoot: null })).toEqual([])
  })
})
