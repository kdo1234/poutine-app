import { readFileSync, rmSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { processStartIdentifiesPid } from '../../../electron/processStartTime.ts'
import { lockIsStale, parseLockOwner, repoWriteLockProtocol as protocol, withRepoWriteLock, writeLockDir } from './vaultWriter.mjs'
import { useTempDirs } from '../../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

// The soak's writer speaks the same repo write lock protocol as Electron and the helper
// (shared/contracts/repo-write-lock/protocol.json, SYNC-3).
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('soak vault writer: repo write lock', () => {
  for (const testCase of protocol.ownerCases) {
    it(`owner file: ${testCase.name}`, () => {
      expect(parseLockOwner(testCase.text)).toEqual(testCase.owner)
    })
  }

  for (const testCase of protocol.stalenessCases) {
    it(`staleness: ${testCase.name}`, () => {
      expect(lockIsStale(testCase)).toBe(testCase.stale)
    })
  }

  it('writes an owner file the protocol can read, and removes the lock on release', async () => {
    const root = temp.make('poutine-soak-lock-')
    roots.push(root)
    const owner = await withRepoWriteLock(root, async () => parseLockOwner(readFileSync(join(writeLockDir(root), protocol.ownerFile), 'utf8')))
    expect(owner?.pid).toBe(process.pid)
    // win32 cannot read a process start, so the owner file records null (WN11).
    expect(owner?.start).toEqual(processStartIdentifiesPid() ? expect.any(Number) : null)
    expect(() => readFileSync(join(writeLockDir(root), protocol.ownerFile))).toThrow()
  })
})
