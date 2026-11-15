import { existsSync, rmSync } from 'node:fs'

import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { vaultRelativeIndexPath } from '../src/services/readModel/indexPaths'
import { ensureDirectoryInsideVault } from './atomicWrite'
import { pathIsInsideRoot } from './security'
import { relativeVaultMutationPath } from './vaultRelativePath'
import { committableRelativePath } from './workspaceGit'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// PORT-1: every vault-file path in the write queue, its change events, the index-service
// protocol and index rows is vault-relative with `/`, whatever the platform's separator.
describe('vault-relative paths (PORT-1)', () => {
  it('names a queue path with `/` on Windows-style paths', () => {
    expect(relativeVaultMutationPath('C:\\Vaults\\Work', 'C:\\Vaults\\Work\\task\\task_alpha.toml', path.win32)).toBe('task/task_alpha.toml')
    expect(relativeVaultMutationPath('C:\\Vaults\\Work\\', 'C:\\Vaults\\Work\\notes\\daily\\note_a.md', path.win32)).toBe('notes/daily/note_a.md')
  })

  it('names a queue path with `/` on POSIX paths', () => {
    expect(relativeVaultMutationPath('/Vaults/Work', '/Vaults/Work/task/task_alpha.toml', path.posix)).toBe('task/task_alpha.toml')
  })

  it('names a file outside the root by its base name', () => {
    expect(relativeVaultMutationPath('C:\\Vaults\\Work', 'D:\\Elsewhere\\eval.yaml', path.win32)).toBe('eval.yaml')
    expect(relativeVaultMutationPath('/Vaults/Work', '/Elsewhere/eval.yaml', path.posix)).toBe('eval.yaml')
  })

  it('stores index-row paths vault-relative with `/` from a Windows-style absolute path', () => {
    expect(vaultRelativeIndexPath('C:\\Vaults\\Work', 'C:\\Vaults\\Work\\task\\task_alpha.toml')).toBe('task/task_alpha.toml')
    expect(vaultRelativeIndexPath('C:\\Vaults\\Work', 'task\\task_alpha.toml')).toBe('task/task_alpha.toml')
    expect(vaultRelativeIndexPath('/Vaults/Work', '/Vaults/Work/task/task_alpha.toml')).toBe('task/task_alpha.toml')
  })

  // WN3: a folder whose name starts with two dots is inside the vault; only `..` itself leaves it.
  it('keeps a `..name` folder inside the vault in every containment check', () => {
    expect(relativeVaultMutationPath('/Vaults/Work', '/Vaults/Work/..archive/a.md', path.posix)).toBe('..archive/a.md')
    expect(relativeVaultMutationPath('C:\\Vaults\\Work', 'C:\\Vaults\\Work\\..archive\\a.md', path.win32)).toBe('..archive/a.md')
    expect(pathIsInsideRoot('/Vaults/Work', '/Vaults/Work/..archive/a.md')).toBe(true)
    expect(pathIsInsideRoot('/Vaults/Work', '/Vaults/Work/../a.md')).toBe(false)
    expect(pathIsInsideRoot('/Vaults/Work', '/Vaults/Workshop/a.md')).toBe(false)
    expect(committableRelativePath('/Vaults/Work', '..archive/a.md')).toBe('..archive/a.md')
    expect(committableRelativePath('/Vaults/Work', '/Vaults/a.md')).toBe('')
    const root = temp.make('poutine-dotdot-')
    try {
      expect(ensureDirectoryInsideVault(root, '..archive/2026')).toBe(path.join(root, '..archive', '2026'))
      expect(existsSync(path.join(root, '..archive', '2026'))).toBe(true)
      expect(() => ensureDirectoryInsideVault(root, '../outside')).toThrow(/outside the vault/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
