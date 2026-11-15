// TQ5: faults the vault's atomic write must survive without touching the previous file: an
// fsync that fails (EIO) and a rename across volumes (EXDEV), through atomicWrite's fault seams.
import { readdirSync, readFileSync, rmSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { installFsyncForTests, installRenameForTests, writeFileAtomicSync } from './atomicWrite'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const fail = (code: string, syscall: string) => () => {
  throw Object.assign(new Error(`${code}: ${syscall} failed`), { code, syscall })
}

const folders: string[] = []

function clearFaults() {
  installFsyncForTests(null)
  installRenameForTests(null)
}

afterEach(() => {
  clearFaults()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

function planted() {
  const root = temp.make('poutine-fs-faults-')
  folders.push(root)
  const target = join(root, 'note.md')
  writeFileAtomicSync(target, 'old\n', { mode: 0o644 })
  return { root, target }
}

describe('writeFileAtomicSync fs faults (TQ5)', () => {
  it.each([
    ['an fsync that fails with EIO', () => installFsyncForTests(fail('EIO', 'fsync')), 'EIO'],
    ['a rename across volumes (EXDEV)', () => installRenameForTests(fail('EXDEV', 'rename')), 'EXDEV'],
  ] as const)('%s throws, keeps the previous file and leaves no temp file', (_name, inject, code) => {
    const { root, target } = planted()
    inject()
    expect(() => writeFileAtomicSync(target, 'new\n')).toThrow(expect.objectContaining({ code }))
    clearFaults()
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    expect(readdirSync(root).filter((name) => name.startsWith('.ptmp-'))).toEqual([])
  })
})
