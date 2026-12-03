import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createElectronGitRepoBackupStore } from './gitRepoBackupStore'
import { poutineElectronLogger } from './logger'
import { gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'

const { makeVault, makeDeps } = gitRepoBackupFixtures()

const loggedEvents = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((call: readonly unknown[]) => call[0])

async function loopAt(path: string) {
  await symlink(path.split('/').pop() ?? path, path)
}

describe('backup and vault reads surface their errors', () => {
  it('a backup list logs an unreadable archive and an unpacked folder that cannot be sanitized, and skips both', async () => {
    const { parent, root } = await makeVault()
    const loop = join(parent, 'loop.tgz')
    await loopAt(loop)
    await mkdir(join(parent, 'old.unpacked'))
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const listed = await createElectronGitRepoBackupStore(makeDeps(root).deps).listVaultGitRepoArchives(root)
      expect(listed.archives.map((archive) => archive.name)).not.toContain('loop.tgz')
      expect(listed.extracts.map((extract) => extract.name)).not.toContain('old.unpacked')
      // A link named like an archive is not followed, so there is no stat error to log.
      expect(loggedEvents(logged)).not.toContain('backup.list_entry_unreadable')
      expect(loggedEvents(logged)).toContain('backup.unpacked_sanitize_failed')
    } finally {
      logged.mockRestore()
    }
  })

  it('does not follow a non-backup name in the backup folder', async () => {
    const { parent, root } = await makeVault()
    await loopAt(join(parent, 'My Music'))
    await writeFile(join(parent, 'Vault-git-repo-1.tgz'), 'archive')
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const listed = await createElectronGitRepoBackupStore(makeDeps(root).deps).listVaultGitRepoArchives(root)
      expect(listed.archives.map((archive) => archive.name)).toEqual(['Vault-git-repo-1.tgz'])
      expect(loggedEvents(logged)).not.toContain('backup.list_entry_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('status logs an unreadable .git and still answers that no backup is needed; a missing .git does not log', async () => {
    const { root } = await makeVault()
    const store = createElectronGitRepoBackupStore(makeDeps(root).deps)
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      await rm(join(root, '.git'), { recursive: true })
      await expect(store.gitRepoBackupStatus(root)).resolves.toEqual({ needsBackup: false, archiveCount: 0 })
      expect(loggedEvents(logged)).not.toContain('backup.status_git_dir_unreadable')
      await loopAt(join(root, '.git'))
      await expect(store.gitRepoBackupStatus(root)).resolves.toEqual({ needsBackup: false, archiveCount: 0 })
      expect(loggedEvents(logged)).toContain('backup.status_git_dir_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('creating an archive logs an unreadable .git and still throws the missing-directory error', async () => {
    const { root } = await makeVault()
    await rm(join(root, '.git'), { recursive: true })
    await loopAt(join(root, '.git'))
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      await expect(createElectronGitRepoBackupStore(makeDeps(root).deps).createVaultGitRepoArchive(root)).rejects.toThrow('Vault does not have a .git directory to archive.')
      expect(loggedEvents(logged)).toContain('backup.git_dir_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('restoring an unpacked backup logs an unreadable .git and still throws the missing-directory error', async () => {
    const { parent, root } = await makeVault()
    const extract = join(parent, 'old.unpacked')
    await mkdir(extract)
    await loopAt(join(extract, '.git'))
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      await expect(createElectronGitRepoBackupStore(makeDeps(root).deps).restoreVaultGitRepoArchiveExtract(root, extract)).rejects.toThrow('Selected unpacked backup does not contain a .git directory.')
      expect(loggedEvents(logged)).toContain('backup.unpacked_git_dir_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('recovery logs a .git that cannot be stated and does not rename the staged git directory onto it (READ-2)', async () => {
    const { root } = await makeVault()
    await rm(join(root, '.git'), { recursive: true })
    await loopAt(join(root, '.git'))
    await mkdir(join(root, '.git.restore-new'))
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      await expect(createElectronGitRepoBackupStore(makeDeps(root).deps).recoverInterruptedRestore(root)).rejects.toThrow()
      expect(loggedEvents(logged)).toContain('backup.swap_stat_failed')
    } finally {
      logged.mockRestore()
    }
    const { lstat } = await import('node:fs/promises')
    expect((await lstat(join(root, '.git'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(root, '.git.restore-new'))).isDirectory()).toBe(true)
  })

  it('a restore marker that cannot be read or parsed is logged and treated as no marker', async () => {
    const { root } = await makeVault()
    const marker = join(root, '.git.restore-checkout')
    await writeFile(marker, '{')
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    const store = createElectronGitRepoBackupStore(makeDeps(root).deps)
    try {
      await store.recoverInterruptedRestore(root).catch(() => undefined)
      expect(loggedEvents(logged)).toContain('backup.restore_marker_unreadable')
      logged.mockClear()
      await rm(marker, { force: true })
      await mkdir(marker)
      await store.recoverInterruptedRestore(root).catch(() => undefined)
      expect(loggedEvents(logged)).toContain('backup.restore_marker_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
