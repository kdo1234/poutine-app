import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createElectronGitRepoBackupStore, type ElectronGitRepoBackupStoreDeps } from './gitRepoBackupStore'
import { poutineElectronLogger } from './logger'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-backup-list-')

function listDeps(): ElectronGitRepoBackupStoreDeps {
  return {
    assertTrustedVaultRoot: async (value) => value,
    ensureWorkspaceGitRepoLocked: async () => undefined,
    withRepoWriteLock: async (_root, fn) => fn(),
    flushAllWorkspaceGitCommits: async () => ({ ok: true }),
    flushAllRendererUnsavedData: async () => ({ ok: true }),
    readAppSettings: async () => ({}),
    currentVaultPathFromSettings: () => '',
    runCommand: async () => ({ code: 0, stdout: '', stderr: '' }),
    runGit: async () => ({ code: 0, stdout: '', stderr: '' }),
    compactLocalTimestamp: () => '',
    broadcastToWindows: () => undefined,
    hasPendingLanSyncCommands: () => false,
    beginVaultRestore: () => undefined,
    endVaultRestore: () => undefined,
    runExclusiveRestore: async (_root, run) => run(),
    documentsPath: () => '',
    showItemInFolder: () => undefined,
    appVersion: () => '1.0.0',
  }
}

describe('listing backups skips names that are not backups', () => {
  it('does not follow a shell junction beside the vault', async () => {
    const parent = temp.make('poutine-backup-list-')
    const root = join(parent, 'Vault')
    await mkdir(root)
    const junction = join(parent, 'My Music')
    // A link whose target is itself. Statting it throws; the list must not stat it.
    if (process.platform === 'win32') await symlink(junction, junction, 'junction')
    else await symlink('My Music', junction)
    await writeFile(join(parent, 'Vault-git-repo-1.tgz'), 'archive')
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const listed = await createElectronGitRepoBackupStore(listDeps()).listVaultGitRepoArchives(root)
      expect(listed.archives.map((archive) => archive.name)).toEqual(['Vault-git-repo-1.tgz'])
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('backup.list_entry_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
