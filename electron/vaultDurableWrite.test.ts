import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { backoffDelayMs } from '../src/domain/backoff'
import { useTempDirs } from '../src/test/tempDirs'
import { installRenameForTests } from './atomicWrite'
import { durableRenameRetry, writeVaultFileDurably } from './vaultDurableWrite'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

afterEach(() => {
  installRenameForTests(null)
})

function noteFile(): { root: string; note: string; target: string } {
  const root = temp.make('poutine-durable-')
  const note = join(root, 'note')
  mkdirSync(note)
  const target = join(note, 'a.md')
  writeFileSync(target, 'old\n')
  return { root, note, target }
}

function sharingViolation(code: 'EPERM' | 'EBUSY'): Error {
  return Object.assign(new Error(`${code}: rename`), { code })
}

describe('writeVaultFileDurably rename retry (WN10)', () => {
  it.each(['EPERM', 'EBUSY'] as const)('retries a %s rename while the parent is writable and leaves the old file', async (code) => {
    const { target } = noteFile()
    let renames = 0
    const waits: number[] = []
    installRenameForTests(() => {
      renames += 1
      throw sharingViolation(code)
    })
    await expect(writeVaultFileDurably(target, 'new\n', {
      wait: (ms) => { waits.push(ms) },
    })).rejects.toMatchObject({ code })
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(durableRenameRetry.retries).toBe(3)
    expect(renames).toBe(durableRenameRetry.retries + 1)
    expect(waits).toEqual([0, 1, 2].map((attempt) => backoffDelayMs(durableRenameRetry, attempt)))
  })

  it('publishes on a later rename after a sharing violation', async () => {
    const { target } = noteFile()
    let left = 2
    const waits: number[] = []
    installRenameForTests((from, to) => {
      if (left > 0) {
        left -= 1
        throw sharingViolation('EPERM')
      }
      renameSync(from, to)
    })
    await writeVaultFileDurably(target, 'new\n', { wait: (ms) => { waits.push(ms) } })
    expect(readFileSync(target, 'utf8')).toBe('new\n')
    expect(waits).toEqual([0, 1].map((attempt) => backoffDelayMs(durableRenameRetry, attempt)))
  })

  it('writes in place when the parent is not writable and does not retry', async () => {
    const { root, note, target } = noteFile()
    chmodSync(note, 0o555)
    const waits: number[] = []
    try {
      await writeVaultFileDurably(target, 'new\n', { vaultRoot: root, wait: (ms) => { waits.push(ms) } })
      expect(readFileSync(target, 'utf8')).toBe('new\n')
      expect(waits).toEqual([])
    } finally {
      chmodSync(note, 0o755)
    }
  })
})
