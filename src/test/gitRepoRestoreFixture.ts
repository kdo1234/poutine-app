import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import { runCommand, runGit } from '../../electron/commandRunner'
import { createElectronGitRepoBackupStore, type ElectronGitRepoBackupStoreDeps } from '../../electron/gitRepoBackupStore'
import { gitRepoTar } from '../../electron/gitRepoTar'
import { openExclusiveOwnerWriteStream } from '../../electron/atomicWrite'
import { restoreContract } from '../domain/restoreContract.generated'
import { localDateKey } from '../domain/dateKeys'
import { markCurrentFormat, setupGit } from './gitRepoBackupFixture'

type FixtureDeps = {
  makeDeps: (root: string, overrides?: Partial<ElectronGitRepoBackupStoreDeps>) => { deps: ElectronGitRepoBackupStoreDeps }
  committedVault: () => Promise<{ parent: string; root: string }>
}

/** The device-data restore fixtures shared by the restore test files: a committed vault, its backup, planted device files. */
export function gitRepoRestoreFixtures({ makeDeps, committedVault }: FixtureDeps) {
  async function ignoreDeviceFiles(root: string) {
    await writeFile(join(root, '.gitignore'), '.poutine/\nusage/\n*.local-backup\n*.local-backup.*\n')
    setupGit(root, ['add', '.gitignore'])
    setupGit(root, ['commit', '-q', '-m', 'ignore device files'])
  }

  async function plantDeviceData(root: string) {
    await mkdir(join(root, '.poutine', 'sync', 'conflicts'), { recursive: true })
    await writeFile(join(root, '.poutine', 'sync', 'conflict-inbox.json'), JSON.stringify([{ id: 'ipad:note/a.md', objectPath: 'note/a.md' }]))
    await writeFile(join(root, '.poutine', 'sync', 'conflicts', 'local-save_1'), 'other\n')
    await writeFile(join(root, '.poutine', 'agent-runs.jsonl'), 'runs\n')
    await writeFile(join(root, '.poutine', 'sync', 'pairing-audit.json'), 'pair\n')
    await mkdir(join(root, 'usage'), { recursive: true })
    await writeFile(join(root, 'usage', 'local.txt'), 'usage\n')
    await writeFile(join(root, 'widget.local-backup'), 'local-backup\n')
    await mkdir(join(root, 'note'), { recursive: true })
    await writeFile(join(root, 'note', 'scratch.md'), 'scratch\n')
    await writeFile(join(root, 'note', 'scratch.local-backup'), 'kept-copy\n')
    await mkdir(join(root, 'settings'), { recursive: true })
    await writeFile(join(root, 'settings', 'app-settings.json'), '{"theme":"dark"}\n')
    await writeFile(join(root, '.hidden-root.md'), 'hidden\n')
    await mkdir(join(root, 'inbox'), { recursive: true })
    await writeFile(join(root, 'inbox', 'scan.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]))
  }

  /** SY3: today's leftovers folder, inside the vault (restore contract). */
  const leftoversFolderOf = (root: string) => join(root, ...restoreContract.leftoversFolder.split('/'), localDateKey())

  /** SY3: the files the backup does not hold, by relative path. */
  const leftoverFiles: Record<string, string | Buffer> = {
    '.hidden-root.md': 'hidden\n',
    'inbox/scan.pdf': Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]),
    'note/scratch.md': 'scratch\n',
  }

  async function expectDeviceDataKept(root: string, leftovers: { folder: string; count: number } | undefined) {
    // SY2: device-local state is carried, and an open conflict is flagged as from before the restore.
    expect(JSON.parse(await readFile(join(root, '.poutine', 'sync', 'conflict-inbox.json'), 'utf8'))).toEqual([{ id: 'ipad:note/a.md', objectPath: 'note/a.md', beforeRestore: true }])
    await expect(readFile(join(root, 'settings', 'app-settings.json'), 'utf8')).resolves.toBe('{"theme":"dark"}\n')
    await expect(readFile(join(root, '.poutine', 'sync', 'conflicts', 'local-save_1'), 'utf8')).resolves.toBe('other\n')
    await expect(readFile(join(root, '.poutine', 'agent-runs.jsonl'), 'utf8')).resolves.toBe('runs\n')
    await expect(readFile(join(root, '.poutine', 'sync', 'pairing-audit.json'), 'utf8')).resolves.toBe('pair\n')
    await expect(readFile(join(root, 'usage', 'local.txt'), 'utf8')).resolves.toBe('usage\n')
    await expect(readFile(join(root, 'widget.local-backup'), 'utf8')).resolves.toBe('local-backup\n')
    await expect(readFile(join(root, 'note', 'scratch.local-backup'), 'utf8')).resolves.toBe('kept-copy\n')
    // SY3: every other file the backup does not hold is moved, never deleted, keeping its path.
    expect(leftovers).toEqual({ folder: leftoversFolderOf(root), count: 3 })
    for (const [rel, content] of Object.entries(leftoverFiles)) {
      expect(existsSync(join(root, rel)), rel).toBe(false)
      await expect(readFile(join(leftovers?.folder ?? '', rel))).resolves.toEqual(Buffer.from(content))
    }
    const tracked = setupGit(root, ['ls-files', '-z'])
    for (const kept of ['.poutine/agent-runs.jsonl', 'usage/local.txt', 'note/scratch.local-backup', 'widget.local-backup']) {
      expect(tracked.split('\0')).not.toContain(kept)
    }
  }

  /** Runs before each git command of a `realStore`; a test sets it to fail (or race) one. */
  let beforeGit: ((args: string[]) => void) | null = null
  afterEach(() => { beforeGit = null })
  const failGitWith = (hook: ((args: string[]) => void) | null) => { beforeGit = hook }

  function realStore(root: string, backupFolder = '') {
    const gitWithHook = async (command: string, args: string[], options?: Parameters<typeof runCommand>[2]) => {
      if (command === 'git') beforeGit?.(args)
      return runCommand(command, args, options)
    }
    const readAppSettings = vi.fn(async () => (backupFolder ? { customBackupFolderPath: backupFolder } : {}))
    return createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(gitWithHook), runGit: vi.fn(runGit), readAppSettings }).deps)
  }

  async function commitDoomed(root: string) {
    await writeFile(join(root, 'doomed.md'), 'doomed\n')
    setupGit(root, ['add', '--', 'doomed.md'])
    setupGit(root, ['commit', '-q', '-m', 'doomed'])
  }

  async function plainArchive(parent: string, root: string) {
    const archivePath = join(parent, 'Vault-git-repo-260602-000000.tgz')
    await gitRepoTar.create(root, openExclusiveOwnerWriteStream(archivePath))
    await markCurrentFormat(archivePath)
    return archivePath
  }

  /** A backup of the committed vault, then a commit it does not hold and the device data; `restore` runs it. */
  async function vaultWithDeviceData(backupFolder = '') {
    const { parent, root } = await committedVault()
    await ignoreDeviceFiles(root)
    const archivePath = await plainArchive(backupFolder || parent, root)
    await commitDoomed(root)
    await plantDeviceData(root)
    const store = realStore(root, backupFolder)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    const restore = (mode: 'in-place' | 'fresh') => (mode === 'fresh'
      ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)
      : store.restoreVaultGitRepoArchiveExtract(root, extractPath))
    return { parent, root, extractPath, restore }
  }

  return { ignoreDeviceFiles, plantDeviceData, leftoversFolderOf, leftoverFiles, expectDeviceDataKept, failGitWith, realStore, commitDoomed, plainArchive, vaultWithDeviceData }
}
