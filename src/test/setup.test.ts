import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getConfig } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { objectAutosaveDelayMs } from '../app/uiText'
import { setupAppTestLifecycle } from './appTestUtils'
import type * as AtomicWrite from '../../electron/atomicWrite'

type FsyncSeam = Parameters<typeof AtomicWrite.installFsyncForTests>[0]

// What the app lifecycle hands the durable writer's fsync seam, in order (the real seam still gets each one).
const fsyncSeams = vi.hoisted(() => [] as FsyncSeam[])
vi.mock('../../electron/atomicWrite', async (importOriginal) => {
  const real = await importOriginal() as typeof AtomicWrite
  return { ...real, installFsyncForTests: (fsync: FsyncSeam) => { fsyncSeams.push(fsync); real.installFsyncForTests(fsync) } }
})

// Guards against the load-sensitive timeouts that made whole-app UI tests flaky in full runs.
describe('test setup timeouts', () => {
  it('waits at least 5 s for async UI queries', () => {
    expect(getConfig().asyncUtilTimeout).toBeGreaterThanOrEqual(5000)
  })

  it('gives each test at least 30 s', () => {
    const source = readFileSync(join(process.cwd(), 'vitest.config.ts'), 'utf8')
    expect(Number(/testTimeout:\s*(\d+)/.exec(source)?.[1] ?? 0)).toBeGreaterThanOrEqual(30000)
  })
})

describe('app test lifecycle', () => {
  setupAppTestLifecycle()

  // Slow typing under load must not race a 2 s autosave (it saved "Indexed Proj").
  it('keeps autosave out of the way unless a test opts in', () => {
    expect(objectAutosaveDelayMs()).toBeGreaterThanOrEqual(60_000)
  })

  it('writes the on-disk test vault without a real fsync', () => {
    expect(fsyncSeams).toHaveLength(1)
    expect(fsyncSeams[0]).toBeTypeOf('function')
  })
})

// Tests in a file keep their order (vitest.config.ts shuffles files only), so this runs after the block above closed.
describe('after the app tests', () => {
  it('puts real fsync back for whatever runs next, so a durability test keeps it', () => {
    expect(fsyncSeams.at(-1)).toBeNull()
  })
})
