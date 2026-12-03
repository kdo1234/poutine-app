import { afterEach, describe, expect, it, vi } from 'vitest'
import macLock from '../../../sandbox/runtime-lock.json' with { type: 'json' }
import windowsArm64Lock from './cpython-arm64.lock.json' with { type: 'json' }
import windowsX64Lock from './cpython-x64.lock.json' with { type: 'json' }

const realArch = process.arch

afterEach(() => {
  Object.defineProperty(process, 'arch', { value: realArch })
  vi.resetModules()
})

/** The Python agent host and the Learn kernel read the owner's `lock`, not the Settings installer. */
describe('the Windows owner lock', () => {
  it.each([
    ['x64', 'x86_64-pc-windows'],
    ['arm64', 'aarch64-pc-windows'],
  ])('is the %s CPython lock on that machine', async (arch, build) => {
    Object.defineProperty(process, 'arch', { value: arch })
    vi.resetModules()
    const { windowsComponents } = await import('./components')
    expect(Object.keys(windowsComponents.lock?.python.artifacts ?? {})).toEqual([arch])
    expect(windowsComponents.lock?.python.artifacts[arch as 'x64' | 'arm64']?.filename).toContain(build)
  })
})

describe('the Windows runtime packages', () => {
  const versions = (lock: { packages: { name: string; version: string }[] }) => new Map(lock.packages.map((entry) => [entry.name, entry.version]))

  // The Learn kernel imports numpy (mini-PyTorch runs on it) and the Python agent pydantic-ai: a lock
  // without them installs a bare Python in which neither works.
  it.each([
    ['x64', windowsX64Lock],
    ['arm64', windowsArm64Lock],
  ] as const)('%s has every package of the Mac lock at the same version, with a wheel', (arch, lock) => {
    const windows = versions(lock)
    expect([...versions(macLock)].filter(([name, version]) => windows.get(name) !== version)).toEqual([])
    expect(lock.packages.filter((entry) => !(entry.artifacts as Record<string, { sha256: string } | undefined>)[arch]?.sha256)).toEqual([])
    expect(lock.verifyImports).toEqual(macLock.verifyImports)
  })
})
