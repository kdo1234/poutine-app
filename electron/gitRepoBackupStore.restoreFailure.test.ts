import { chmod, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { hasUnsettledRestore, vaultMayAutoCommit } from './gitRepoBackupStore'
import { hostPlatform } from './platform/host'
import { poutineElectronLogger } from './logger'
import { setupGit, gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'
import { gitRepoRestoreFixtures } from '../src/test/gitRepoRestoreFixture'

const { temp, tempDirs, makeDeps, committedVault } = gitRepoBackupFixtures()
const { leftoversFolderOf, leftoverFiles, expectDeviceDataKept, failGitWith, realStore, vaultWithDeviceData } = gitRepoRestoreFixtures({ makeDeps, committedVault })

describe('restore keeps device files and removes a decrypted unpack', () => {
  async function expectLeftoversIn(folder: string) {
    for (const [rel, content] of Object.entries(leftoverFiles)) await expect(readFile(join(folder, rel)), rel).resolves.toEqual(Buffer.from(content))
  }

  it.each(['in-place', 'fresh'] as const)('a %s checkout that fails after writing the tree is undone at once: the vault is as it was and every leftover is back', async (mode) => {
    const { root, restore } = await vaultWithDeviceData()
    let failed = false
    failGitWith((args) => {
      if (failed || !args.includes('reset')) return
      failed = true
      setupGit(root, ['reset', '-q', '--hard', 'HEAD'])
      throw new Error('checkout failed')
    })
    await expect(restore(mode)).rejects.toThrow(/^checkout failed$/u)
    await expect(readFile(join(root, 'doomed.md'), 'utf8')).resolves.toBe('doomed\n')
    await expectLeftoversIn(root)
    expect(existsSync(leftoversFolderOf(root))).toBe(false)
    expect(hasUnsettledRestore(root)).toBe(false)
    expect(setupGit(root, ['status', '--porcelain', '--untracked-files=no']).trim()).toBe('')
  }, 30000)

  it('a restore whose undo fails is logged with where the vault ended up, and finishes forward instead of leaving a mixed tree', async () => {
    const { root, restore } = await vaultWithDeviceData()
    let failed = false
    // The first checkout fails; the undo's ref move (the apply's carries -m) fails too, so HEAD
    // stays at the restore's commit and the settle finishes the restore.
    failGitWith((args) => {
      if (!failed && args.includes('reset')) {
        failed = true
        throw new Error('checkout failed')
      }
      if (args.includes('update-ref') && !args.includes('-m') && !args.includes('refs/poutine/restore-source')) throw new Error('ref locked')
    })
    const logged = vi.spyOn(poutineElectronLogger, 'exception')
    await restore('in-place')
    expect(logged).toHaveBeenCalledWith('backup_restore.undo_failed', expect.objectContaining({ message: 'ref locked' }), { settled: 'restored' })
    logged.mockRestore()
    expect(existsSync(join(root, 'doomed.md'))).toBe(false)
    expect(hasUnsettledRestore(root)).toBe(false)
    expect(setupGit(root, ['status', '--porcelain', '--untracked-files=no']).trim()).toBe('')
  }, 30000)

  it('a restore that can neither finish nor be undone commits nothing until launch recovery finishes it, and a file changed since moves aside instead of being overwritten', async () => {
    const { root, restore } = await vaultWithDeviceData()
    // Every checkout fails, and so does the undo's ref move (the apply's carries -m).
    failGitWith((args) => {
      if (args.includes('reset')) throw new Error('disk failed')
      if (args.includes('update-ref') && !args.includes('-m') && !args.includes('refs/poutine/restore-source')) throw new Error('ref locked')
    })
    const logged = vi.spyOn(poutineElectronLogger, 'exception')
    const error = await restore('in-place').then(() => null, (caught: unknown) => caught as Error)
    const folder = leftoversFolderOf(root)
    // N6: the undo's own failure is named and logged, never dropped.
    expect(error?.message).toBe(`disk failed The vault could not be put back as it was either (ref locked; disk failed). Poutine finishes the restore the next time it opens this vault. The files it moved aside are in ${folder}.`)
    expect(logged).toHaveBeenCalledWith('backup_restore.undo_failed', expect.objectContaining({ message: 'ref locked' }), { settled: 'unsettled' })
    logged.mockRestore()
    expect(hasUnsettledRestore(root)).toBe(true)
    const owned = { knownVault: true, restoreRunning: false, ownsInstanceLock: true }
    expect(vaultMayAutoCommit(root, owned)).toBe(false)
    failGitWith(null)
    await writeFile(join(root, 'b.md'), 'mine\n')

    // What the settle left aside is the vault-open notice's: the leftovers moved first and b.md.
    const recovered = await realStore(root).recoverInterruptedRestore(root)

    expect(recovered).toEqual({ folder, count: (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).length })
    expect(recovered?.count).toBeGreaterThan(1)
    expect(hasUnsettledRestore(root)).toBe(false)
    expect(vaultMayAutoCommit(root, owned)).toBe(true)
    for (const refused of [{ knownVault: false }, { restoreRunning: true }, { ownsInstanceLock: false }]) {
      expect(vaultMayAutoCommit(root, { ...owned, ...refused }), JSON.stringify(refused)).toBe(false)
    }
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(existsSync(join(root, 'doomed.md'))).toBe(false)
    await expect(readFile(join(folder, 'b.md'), 'utf8')).resolves.toBe('mine\n')
    await expectLeftoversIn(folder)
  }, 30000)

  it('launch recovery of a marker it cannot read checks HEAD out and moves a changed file aside', async () => {
    const { root } = await vaultWithDeviceData()
    await writeFile(join(root, '.git.restore-checkout'), 'b.md')
    await writeFile(join(root, 'b.md'), 'mine\n')

    await expect(realStore(root).recoverInterruptedRestore(root)).resolves.toEqual({ folder: leftoversFolderOf(root), count: 1 })

    expect(hasUnsettledRestore(root)).toBe(false)
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    await expect(readFile(join(leftoversFolderOf(root), 'b.md'), 'utf8')).resolves.toBe('mine\n')
  }, 30000)

  it('PF4: settling hashes the worktree over stdin, and a path with a newline or CR or a leading quote is hashed alone', async () => {
    const { root } = await committedVault()
    // NTFS rejects newline, CR and quote in a file name, so those names cannot reach git on Windows.
    if (hostPlatform() === 'win32') {
      for (const name of ['line\nbreak.md', 'ends-in-cr\r', '"quoted".md']) await expect(writeFile(join(root, name), 'x'), name).rejects.toThrow()
      await writeFile(join(root, 'plain.md'), 'plain.md vault\n')
      setupGit(root, ['add', '-A'])
      setupGit(root, ['commit', '-q', '-m', 'plain'])
      await writeFile(join(root, '.git.restore-checkout'), 'b.md')
      await writeFile(join(root, 'plain.md'), 'mine\n')
      await expect(realStore(root).recoverInterruptedRestore(root)).resolves.toEqual({ folder: leftoversFolderOf(root), count: 1 })
      await expect(readFile(join(root, 'plain.md'), 'utf8')).resolves.toBe('plain.md vault\n')
      await expect(readFile(join(leftoversFolderOf(root), 'plain.md'), 'utf8')).resolves.toBe('mine\n')
      return
    }
    const awkward = ['line\nbreak.md', 'ends-in-cr\r', '"quoted".md', 'plain.md']
    for (const name of awkward) await writeFile(join(root, name), `${name} vault\n`)
    setupGit(root, ['add', '-A'])
    setupGit(root, ['commit', '-q', '-m', 'awkward names'])
    await writeFile(join(root, '.git.restore-checkout'), 'b.md')
    await writeFile(join(root, 'line\nbreak.md'), 'mine\n')
    await writeFile(join(root, '"quoted".md'), 'mine\n')

    await expect(realStore(root).recoverInterruptedRestore(root)).resolves.toEqual({ folder: leftoversFolderOf(root), count: 2 })

    for (const name of awkward) await expect(readFile(join(root, name), 'utf8')).resolves.toBe(`${name} vault\n`)
    await expect(readFile(join(leftoversFolderOf(root), 'line\nbreak.md'), 'utf8')).resolves.toBe('mine\n')
    await expect(readFile(join(leftoversFolderOf(root), '"quoted".md'), 'utf8')).resolves.toBe('mine\n')
    expect(existsSync(join(leftoversFolderOf(root), 'plain.md'))).toBe(false)
    expect(existsSync(join(leftoversFolderOf(root), 'ends-in-cr\r'))).toBe(false)
  }, 30000)

  it.each(['in-place', 'fresh'] as const)('a %s restore of a vault whose parent folder is read-only writes only inside the vault', async (mode) => {
    // The backup folder is elsewhere (a picked folder), as a vault whose parent is read-only needs.
    const backupFolder = await temp.make('poutine-backup-folder-')
    tempDirs.push(backupFolder)
    const { parent, root, restore } = await vaultWithDeviceData(backupFolder)
    const before = readdirSync(parent).sort()
    await chmod(parent, 0o555)
    try {
      const result = await restore(mode)
      expect(dirname(result.backupPath)).toBe(backupFolder)
      await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
      expect(existsSync(join(root, 'doomed.md'))).toBe(false)
      await expectDeviceDataKept(root, result.leftovers)
    } finally {
      await chmod(parent, 0o755)
    }
    expect(readdirSync(parent).sort()).toEqual(before)
  }, 30000)

})
