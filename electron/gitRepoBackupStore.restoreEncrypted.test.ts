import { readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runGit } from './commandRunner'
import { isGcmBackupPrefix } from './backupGcm'
import { createElectronGitRepoBackupStore, latestBackupEncryptedMessage } from './gitRepoBackupStore'
import { gitRepoTar } from './gitRepoTar'
import { plaintextDirOf, plaintextIn, tarStandIn, untilAborted, gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'
import { gitRepoRestoreFixtures } from '../src/test/gitRepoRestoreFixture'

const { makeDeps, committedVault } = gitRepoBackupFixtures()
const { ignoreDeviceFiles, plantDeviceData, expectDeviceDataKept, realStore, commitDoomed, plainArchive } = gitRepoRestoreFixtures({ makeDeps, committedVault })

describe('restore keeps device files and removes a decrypted unpack', () => {
  async function restoreEncrypted(mode: 'in-place' | 'fresh') {
    const { parent, root } = await committedVault()
    await ignoreDeviceFiles(root)
    const store = realStore(root)
    const archivePath = await store.createVaultGitRepoArchive(root, { password: 'correct horse' })
    expect(isGcmBackupPrefix(await readFile(archivePath))).toBe(true)
    await commitDoomed(root)
    await plantDeviceData(root)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    const restore = mode === 'fresh'
      ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)
      : store.restoreVaultGitRepoArchiveExtract(root, extractPath)
    const result = await restore
    expect(result.backupPath.endsWith('.tgz.enc')).toBe(true)
    expect(isGcmBackupPrefix(await readFile(result.backupPath))).toBe(true)
    expect(result.backupPath).not.toBe(archivePath)
    const names = await readdir(parent)
    expect(names.filter((name) => name.endsWith('.tgz'))).toEqual([])
    expect(names.some((name) => name.includes('.dec.tgz') || name.endsWith('.tmp.tgz'))).toBe(false)
    expect(existsSync(extractPath)).toBe(false)
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(existsSync(join(root, 'doomed.md'))).toBe(false)
    await expectDeviceDataKept(root, result.leftovers)
  }

  it('an encrypted in-place restore writes a GCM safety backup and removes the unpack', async () => {
    await restoreEncrypted('in-place')
  })

  it('an encrypted fresh restore writes a GCM safety backup and removes the unpack', async () => {
    await restoreEncrypted('fresh')
  })

  it('names a new backup with a stem no backup of either kind or unpack holds, so a plain and an encrypted one made in one second never share an unpack', async () => {
    const { parent, root } = await committedVault()
    const store = realStore(root)
    const plain = await store.createVaultGitRepoArchive(root)
    const encrypted = await store.createVaultGitRepoArchive(root, { password: 'correct horse' })
    await writeFile(join(parent, 'Vault-git-repo-260602-123456-3.unpacked'), '')
    const third = await store.createVaultGitRepoArchive(root)
    expect([plain, encrypted, third].map((path) => basename(path))).toEqual([
      'Vault-git-repo-260602-123456.tgz',
      'Vault-git-repo-260602-123456-2.tgz.enc',
      'Vault-git-repo-260602-123456-4.tgz',
    ])
    // Both unpack and restore: the plain one's unpack is its own, not the encrypted one's.
    const plainUnpack = await store.extractVaultGitRepoArchive(root, plain)
    const encryptedUnpack = await store.extractVaultGitRepoArchive(root, encrypted, { password: 'correct horse' })
    expect(basename(plainUnpack)).not.toBe(basename(encryptedUnpack))
    await store.restoreVaultGitRepoArchiveExtract(root, encryptedUnpack)
    await expect(store.restoreVaultGitRepoArchiveExtract(root, plainUnpack, { password: 'correct horse' })).resolves.toMatchObject({ backupPath: expect.stringMatching(/\.tgz\.enc$/u) })
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
  })

  it.each(['in-place', 'fresh'] as const)('a %s restore of a plain backup encrypts its safety backup when the latest backup is encrypted (SY9)', async (mode) => {
    const { parent, root } = await committedVault()
    const archivePath = await plainArchive(parent, root)
    const store = realStore(root)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    await store.createVaultGitRepoArchive(root, { password: 'correct horse' })
    const restore = (options?: { password?: string }) => mode === 'fresh'
      ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath, options)
      : store.restoreVaultGitRepoArchiveExtract(root, extractPath, options)
    const plainArchives = async () => (await readdir(parent)).filter((name) => name.endsWith('.tgz'))
    const plainBefore = await plainArchives()

    await expect(restore()).rejects.toThrow(latestBackupEncryptedMessage)
    expect(await plainArchives()).toEqual(plainBefore)

    const result = await restore({ password: 'correct horse' })
    expect(result.backupPath.endsWith('.tgz.enc')).toBe(true)
    expect(isGcmBackupPrefix(await readFile(result.backupPath))).toBe(true)
    expect(await plainArchives()).toEqual(plainBefore)
  })

  it('removes a decrypted unpack when an encrypted extract fails', async () => {
    const { parent, root } = await committedVault()
    const archivePath = await realStore(root).createVaultGitRepoArchive(root, { password: 'correct horse' })
    const failing = tarStandIn({ extract: async (tgz, destination, signal) => { await gitRepoTar.extract(tgz, destination, signal); throw new Error('tar failed') } })
    const store = createElectronGitRepoBackupStore(makeDeps(root, { tar: failing, runGit: vi.fn(runGit) }).deps)
    const unpack = join(parent, 'Vault-git-repo-260602-123456.unpacked')

    await expect(store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })).rejects.toThrow(/tar failed/u)

    expect(existsSync(unpack)).toBe(false)
    expect(plaintextIn(parent)).toEqual([])
    expect(readdirSync(plaintextDirOf(root))).toEqual([])
  })

  it('removes a decrypted unpack when an encrypted extract is cancelled', async () => {
    const { parent, root } = await committedVault()
    const archivePath = await realStore(root).createVaultGitRepoArchive(root, { password: 'correct horse' })
    let commandSignal: AbortSignal | undefined
    const hanging = tarStandIn({ extract: (_tgz, _destination, signal) => { commandSignal = signal; return untilAborted(signal) } })
    const store = createElectronGitRepoBackupStore(makeDeps(root, { tar: hanging, runGit: vi.fn(runGit) }).deps)

    const extract = store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    await expect.poll(() => commandSignal).toBeDefined()
    const [folder] = readdirSync(plaintextDirOf(root))
    const unpack = join(plaintextDirOf(root), folder ?? '', 'Vault-git-repo-260602-123456.unpacked')
    expect(existsSync(unpack)).toBe(true)
    expect(plaintextIn(parent)).toEqual([])
    await expect(store.cancelBackupOperation()).resolves.toEqual({ ok: true })
    await expect(extract).rejects.toThrow('cancelled')
    expect(existsSync(unpack)).toBe(false)
    expect(readdirSync(plaintextDirOf(root))).toEqual([])
  })
})
