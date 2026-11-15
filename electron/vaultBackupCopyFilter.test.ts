import { describe, expect, it } from 'vitest'
import vaultGitExclusions from '../shared/vault-git-exclusions.json' with { type: 'json' }
import { isVaultBackupCopiedPath, vaultBackupExcludedRoots } from './vaultBackupCopyFilter'

describe('vault backup copy filter (RULE-1: from shared/vault-git-exclusions.json)', () => {
  it('leaves out every directory root of the shared exclusion list', () => {
    expect([...vaultBackupExcludedRoots].sort()).toEqual(vaultGitExclusions.filter((entry) => !entry.includes('/') && !entry.includes('*')).sort())
    expect([...vaultBackupExcludedRoots].sort()).toEqual(['.git.restore-checkout', '.git.restore-new', '.git.restore-old', '.poutine', 'cache', 'diagnostics', 'logs', 'sync-temp', 'tmp', 'usage', 'usage-logs', 'warmup'])
    for (const root of vaultBackupExcludedRoots) {
      expect(isVaultBackupCopiedPath(root)).toBe(false)
      expect(isVaultBackupCopiedPath(`${root}/nested/file.json`)).toBe(false)
      expect(isVaultBackupCopiedPath(`${root}\\nested\\file.json`)).toBe(false)
    }
  })

  it('leaves out a name the list excludes at any depth (SEC-6: `**/.gitattributes`)', () => {
    for (const path of ['.gitattributes', 'note/.gitattributes', 'project/deep/.GitAttributes', 'note\\.gitattributes']) {
      expect(isVaultBackupCopiedPath(path)).toBe(false)
    }
    expect(isVaultBackupCopiedPath('note/gitattributes.md')).toBe(true)
    expect(isVaultBackupCopiedPath('note/.gitattributes.md')).toBe(true)
  })

  it('copies the vault root, objects, settings and folders that only share a prefix', () => {
    expect(isVaultBackupCopiedPath('')).toBe(true)
    expect(isVaultBackupCopiedPath('note/note_1.md')).toBe(true)
    expect(isVaultBackupCopiedPath('settings/app-settings.json')).toBe(true)
    expect(isVaultBackupCopiedPath('settings/settings.yaml')).toBe(true)
    expect(isVaultBackupCopiedPath('logs-archive/a.txt')).toBe(true)
    expect(isVaultBackupCopiedPath('note/cache/a.json')).toBe(true)
    expect(isVaultBackupCopiedPath('.DS_Store')).toBe(false)
    expect(isVaultBackupCopiedPath('note/.DS_Store')).toBe(false)
    expect(isVaultBackupCopiedPath('note/draft.local-backup')).toBe(false)
    expect(isVaultBackupCopiedPath('note/draft.local-backup.md')).toBe(false)
  })
})
