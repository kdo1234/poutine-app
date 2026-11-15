import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backupDisplayName, CapacitorGitRepoBackupAdapter, ElectronGitRepoBackupAdapter, type GitRepoBackupService } from './gitRepoBackupService'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { answerRendererFlush } from '../tests/answerRendererFlush'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

const archive = { name: 'PoutineVault-git-repo-260602-123456.tgz', path: '/backups/PoutineVault-git-repo-260602-123456.tgz', updatedAt: '', size: 100 }
const extract = { name: 'PoutineVault-git-repo-260602-123456.unpacked', path: '/backups/PoutineVault-git-repo-260602-123456.unpacked', updatedAt: '', size: 0, files: [] }

describe.each([
  ['ElectronGitRepoBackupAdapter', (api: PlatformApi) => new ElectronGitRepoBackupAdapter(api, '/vault')],
  ['CapacitorGitRepoBackupAdapter', (api: PlatformApi) => new CapacitorGitRepoBackupAdapter(api, '/vault')],
])('%s shared backup contract', (_name, makeService) => {
  let stopFlush = () => {}
  const gitFlush = vi.fn(async (): Promise<{ ok: true }> => ({ ok: true as const }))

  beforeEach(() => {
    gitFlush.mockReset()
    gitFlush.mockResolvedValue({ ok: true as const })
    initPlatformApi(testPlatformApi({ flushVaultGitCommits: gitFlush }))
    stopFlush = answerRendererFlush(true)
  })

  afterEach(() => {
    stopFlush()
    initPlatformApi(null as never)
  })

  function makeApi(overrides: Partial<PlatformApi> = {}) {
    return {
      backupVaultGitRepo: vi.fn(async () => ({ ok: true as const, path: archive.path })),
      gitRepoBackupStatus: vi.fn(async () => ({ ok: true as const, needsBackup: false, archiveCount: 1 })),
      listVaultGitRepoArchives: vi.fn(async () => ({ ok: true as const, archives: [archive], extracts: [extract] })),
      extractVaultGitRepoArchive: vi.fn(async () => ({ ok: true as const, path: extract.path })),
      restoreVaultGitRepoArchiveExtract: vi.fn(async () => ({ ok: true as const, backupPath: '/backups/safety.tgz' })),
      restoreVaultGitRepoArchiveExtractFresh: vi.fn(async () => ({ ok: true as const, backupPath: '/backups/fresh-safety.tgz' })),
      deleteVaultGitRepoItem: vi.fn(async () => ({ ok: true as const })),
      openVaultGitRepoArchive: vi.fn(async () => ({ ok: true as const })),
      confirmDestructive: vi.fn(async () => ({ confirmed: true })),
      ...overrides,
    } as PlatformApi
  }

  it('delegates supported operations through the platform API', async () => {
    const api = makeApi()
    const service = makeService(api)

    await expect(service.create()).resolves.toEqual({ ok: true as const, path: archive.path })
    await expect(service.status({ sinceHours: 12 })).resolves.toEqual({ ok: true as const, needsBackup: false, archiveCount: 1 })
    await expect(service.list()).resolves.toEqual({ ok: true as const, archives: [archive], extracts: [extract] })
    await expect(service.extract(archive.path)).resolves.toEqual({ ok: true as const, path: extract.path })
    await expect(service.restore(extract.path)).resolves.toEqual({ ok: true as const, backupPath: '/backups/safety.tgz' })
    await expect(service.restoreFresh(extract.path)).resolves.toEqual({ ok: true as const, backupPath: '/backups/fresh-safety.tgz' })
    await expect(service.delete(extract.path)).resolves.toEqual({ ok: true as const })
    await expect(service.open(archive.path)).resolves.toEqual({ ok: true as const })

    expect(api.backupVaultGitRepo).toHaveBeenCalledWith('/vault')
    expect(api.gitRepoBackupStatus).toHaveBeenCalledWith('/vault', { sinceHours: 12 })
    expect(api.extractVaultGitRepoArchive).toHaveBeenCalledWith('/vault', archive.path)
    expect(api.restoreVaultGitRepoArchiveExtract).toHaveBeenCalledWith('/vault', extract.path)
    expect(api.restoreVaultGitRepoArchiveExtractFresh).toHaveBeenCalledWith('/vault', extract.path)
    expect(api.deleteVaultGitRepoItem).toHaveBeenCalledWith('/vault', extract.path)
    expect(api.openVaultGitRepoArchive).toHaveBeenCalledWith('/vault', archive.path)
  })

  it('does not back up or report status when unsaved work was not saved', async () => {
    stopFlush()
    stopFlush = answerRendererFlush(false)
    const api = makeApi()
    const service = makeService(api)

    await expect(service.create()).rejects.toThrow('Unsaved changes were not saved before continuing. Nothing was written.')
    expect(api.backupVaultGitRepo).not.toHaveBeenCalled()

    stopFlush()
    stopFlush = answerRendererFlush(true)
    gitFlush.mockRejectedValue(new Error('git commit failed'))
    await expect(service.status()).rejects.toThrow('git commit failed')
    expect(api.gitRepoBackupStatus).not.toHaveBeenCalled()
  })

  it('rejects archive actions for paths not returned by the latest list', async () => {
    const api = makeApi()
    const service = makeService(api)

    await expect(service.extract('/backups/missing.tgz')).rejects.toThrow('Selected item is not a valid git repo archive in the backup directory.')
    await expect(service.open('/backups/missing.tgz')).rejects.toThrow('Selected item is not a valid git repo archive in the backup directory.')

    expect(api.extractVaultGitRepoArchive).not.toHaveBeenCalled()
    expect(api.openVaultGitRepoArchive).not.toHaveBeenCalled()
  })

  it('rejects restore, fresh restore and delete for paths not returned by the latest list', async () => {
    const api = makeApi()
    const service = makeService(api)

    await expect(service.restore('/backups/missing.unpacked')).rejects.toThrow('Selected unpacked backup is not valid for this backup directory.')
    await expect(service.restoreFresh('/backups/missing.unpacked')).rejects.toThrow('Selected unpacked backup is not valid for this backup directory.')
    await expect(service.delete('/backups/missing.unpacked')).rejects.toThrow('Selected item is not a valid git repo archive or unpacked backup in this backup directory.')

    expect(api.restoreVaultGitRepoArchiveExtract).not.toHaveBeenCalled()
    expect(api.restoreVaultGitRepoArchiveExtractFresh).not.toHaveBeenCalled()
    expect(api.deleteVaultGitRepoItem).not.toHaveBeenCalled()
  })

  it.each([
    ['restore', 'restoreVaultGitRepoArchiveExtract', 'Restore Vault From Backup?', "Poutine replaces this vault's notes and history with the backup from", 'Restore'],
    ['restoreFresh', 'restoreVaultGitRepoArchiveExtractFresh', 'Restore Vault Without History?', 'and erases its change history. Object History will start over.', 'Restore Without History'],
  ] as const)('%s always asks first and does nothing on Cancel (CW1)', async (method, platformMethod, title, message, confirmTitle) => {
    const confirmDestructive = vi.fn<PlatformApi['confirmDestructive']>(async () => ({ confirmed: false }))
    const restore = vi.fn(async () => ({ ok: true as const }))
    const service = makeService(makeApi({ confirmDestructive, [platformMethod]: restore }))

    await expect(service[method](extract.path)).resolves.toEqual({ ok: false, reason: 'cancelled' })

    expect(confirmDestructive).toHaveBeenCalledTimes(1)
    const [asked] = at(confirmDestructive.mock.calls, 0)
    expect({ title: asked.title, confirmTitle: asked.confirmTitle }).toEqual({ title, confirmTitle })
    expect(asked.message).toContain(message)
    // The backup is named by its date, never its file name.
    expect(asked.message).not.toContain('.unpacked')
    expect(restore).not.toHaveBeenCalled()
    expect(gitFlush).not.toHaveBeenCalled()
  })

  it.each(['restore', 'restoreFresh'] as const)('%s passes the entered backup password on for the safety backup (SY9)', async (method) => {
    const restore = vi.fn(async () => ({ ok: true as const }))
    const platformMethod = method === 'restore' ? 'restoreVaultGitRepoArchiveExtract' : 'restoreVaultGitRepoArchiveExtractFresh'
    await makeService(makeApi({ [platformMethod]: restore }))[method](extract.path, { password: 'correct horse' })
    expect(restore).toHaveBeenCalledWith('/vault', extract.path, { password: 'correct horse' })
  })
})

describe('createGitRepoBackupService unavailable behavior', () => {
  it('rejects with the unavailable cause when the platform lacks backup methods, the list too', async () => {
    const service: GitRepoBackupService = new ElectronGitRepoBackupAdapter(testPlatformApi(), '/vault')

    await expect(service.create()).rejects.toThrow('Backups are not available in this version of the app.')
    await expect(service.list()).rejects.toThrow('Browsing backups is not available in this version of the app.')
    await expect(service.extract('/archive.tgz')).rejects.toThrow('Unpacking backups is not available in this version of the app.')
    await expect(service.restore('/archive.unpacked')).rejects.toThrow('Restoring backups is not available in this version of the app.')
    await expect(service.restoreFresh('/archive.unpacked')).rejects.toThrow('Restoring a fresh copy of the vault history is not available in this version of the app.')
    await expect(service.delete('/archive.tgz')).rejects.toThrow('Deleting backups is not available in this version of the app.')
    await expect(service.open('/archive.tgz')).rejects.toThrow('Opening backups is not available in this version of the app.')
  })
})

describe('backupDisplayName', () => {
  it('names saved backups by their date instead of the archive file name', () => {
    const label = backupDisplayName('PoutineVault-git-repo-260602-123456.tgz')
    expect(label).toBe(`Backup from ${new Date(2026, 5, 2, 12, 34, 56).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`)
    expect(backupDisplayName('/parent/PoutineVault-git-repo-260602-123456.tgz.enc')).toBe(label)
  })

  it('labels unpacked backups and never shows archive extensions', () => {
    expect(backupDisplayName('PoutineVault-git-repo-260602-123456.unpacked')).toMatch(/^Unpacked backup from /u)
    expect(backupDisplayName('odd-name.tgz')).toBe('Backup odd-name')
    expect(backupDisplayName('odd-name.tgz.enc')).not.toMatch(/tgz|enc/u)
  })
})
