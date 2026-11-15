import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { answerRendererFlush } from '../tests/answerRendererFlush'
import { makeSettingsGitArchiveActions } from './settingsGitArchiveActions'
import { restoreConfirmation } from './gitRepoBackupService'
import { testPlatformApi } from '../test/testPlatformApi'

describe('settings Git archive actions', () => {
  let stopFlush = () => {}

  beforeEach(() => {
    stopFlush = answerRendererFlush(true)
  })

  afterEach(() => {
    stopFlush()
    initPlatformApi(null as never)
  })

  it('rejects archive actions with the unavailable cause when the platform does not provide them', async () => {
    initPlatformApi(testPlatformApi({}))

    const actions = makeSettingsGitArchiveActions('/vault')

    await expect(actions.onCreateGitArchive()).rejects.toThrow('Backups are not available in this version of the app.')
    await expect(actions.onListGitArchives()).rejects.toThrow('Browsing backups is not available in this version of the app.')
    await expect(actions.onExtractGitArchive('/archive.tgz')).rejects.toThrow('Unpacking backups is not available in this version of the app.')
    await expect(actions.onRestoreGitArchiveExtract('/archive.unpacked')).rejects.toThrow('Restoring backups is not available in this version of the app.')
    await expect(actions.onRestoreGitArchiveExtractFresh('/archive.unpacked')).rejects.toThrow('Restoring a fresh copy of the vault history is not available in this version of the app.')
    await expect(actions.onOpenGitArchiveItem?.('/archive.tgz')).rejects.toThrow('Opening backups is not available in this version of the app.')
  })

  it('delegates archive actions to the platform API with the vault path', async () => {
    const backupVaultGitRepo = vi.fn(async () => ({ ok: true as const, path: '/backup.tgz' }))
    const listVaultGitRepoArchives = vi.fn(async () => ({
      ok: true as const,
      archives: [{ name: 'archive.tgz', path: '/archive.tgz', updatedAt: '', size: 100 }],
      extracts: [{ name: 'archive.unpacked', path: '/archive.unpacked', updatedAt: '', size: 0, files: [] }],
    }))
    const extractVaultGitRepoArchive = vi.fn(async () => ({ ok: true as const, path: '/archive.unpacked' }))
    const restoreVaultGitRepoArchiveExtract = vi.fn(async () => ({ ok: true as const, backupPath: '/restore-backup.tgz' }))
    const restoreVaultGitRepoArchiveExtractFresh = vi.fn(async () => ({ ok: true as const, backupPath: '/fresh-restore-backup.tgz' }))
    const openVaultGitRepoArchive = vi.fn(async () => ({ ok: true as const }))
    const pickBackupFolder = vi.fn(async () => ({ ok: true as const, path: '/Backups', type: 'custom' as const }))
    const getBackupFolderInfo = vi.fn(async () => ({ path: '/Backups', type: 'custom' as const }))
    const clearCustomBackupFolder = vi.fn(async () => ({ ok: true as const, path: '/vault-parent', type: 'default' as const }))
    initPlatformApi(testPlatformApi({
      confirmDestructive: vi.fn(async () => ({ confirmed: true })),
      backupVaultGitRepo,
      flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })),
      listVaultGitRepoArchives,
      extractVaultGitRepoArchive,
      restoreVaultGitRepoArchiveExtract,
      restoreVaultGitRepoArchiveExtractFresh,
      openVaultGitRepoArchive,
      pickBackupFolder,
      getBackupFolderInfo,
      clearCustomBackupFolder,
    }))

    const actions = makeSettingsGitArchiveActions('/vault')

    await expect(actions.onCreateGitArchive()).resolves.toEqual({ ok: true as const, path: '/backup.tgz' })
    await expect(actions.onListGitArchives()).resolves.toEqual({
      ok: true,
      archives: [{ name: 'archive.tgz', path: '/archive.tgz', updatedAt: '', size: 100 }],
      extracts: [{ name: 'archive.unpacked', path: '/archive.unpacked', updatedAt: '', size: 0, files: [] }],
    })
    await expect(actions.onExtractGitArchive('/archive.tgz')).resolves.toEqual({ ok: true as const, path: '/archive.unpacked' })
    await expect(actions.onRestoreGitArchiveExtract('/archive.unpacked')).resolves.toEqual({ ok: true as const, backupPath: '/restore-backup.tgz' })
    await expect(actions.onRestoreGitArchiveExtractFresh('/archive.unpacked')).resolves.toEqual({ ok: true as const, backupPath: '/fresh-restore-backup.tgz' })
    await expect(actions.onOpenGitArchiveItem?.('/archive.tgz')).resolves.toEqual({ ok: true as const })
    await expect(actions.onPickBackupFolder?.()).resolves.toEqual({ ok: true as const, path: '/Backups', type: 'custom' })
    await expect(actions.onGetBackupFolderInfo?.()).resolves.toEqual({ path: '/Backups', type: 'custom' })
    await expect(actions.onClearCustomBackupFolder?.()).resolves.toEqual({ ok: true as const, path: '/vault-parent', type: 'default' })

    expect(backupVaultGitRepo).toHaveBeenCalledWith('/vault')
    expect(listVaultGitRepoArchives).toHaveBeenCalledWith('/vault')
    expect(extractVaultGitRepoArchive).toHaveBeenCalledWith('/vault', '/archive.tgz')
    expect(restoreVaultGitRepoArchiveExtract).toHaveBeenCalledWith('/vault', '/archive.unpacked')
    expect(restoreVaultGitRepoArchiveExtractFresh).toHaveBeenCalledWith('/vault', '/archive.unpacked')
    expect(openVaultGitRepoArchive).toHaveBeenCalledWith('/vault', '/archive.tgz')
    expect(pickBackupFolder).toHaveBeenCalledWith()
    expect(getBackupFolderInfo).toHaveBeenCalledWith()
    expect(clearCustomBackupFolder).toHaveBeenCalledWith()
  })

  it.each([
    ['restore', 'onRestoreGitArchiveExtract', 'restoreVaultGitRepoArchiveExtract'],
    ['restoreFresh', 'onRestoreGitArchiveExtractFresh', 'restoreVaultGitRepoArchiveExtractFresh'],
  ] as const)('confirms before the %s of an unpacked Git backup (CW1)', async (kind, action, platformMethod) => {
    const confirmDestructive = vi.fn(async () => ({ confirmed: true }))
    const restore = vi.fn(async () => ({ ok: true as const, backupPath: '/restore-backup.tgz' }))
    initPlatformApi({
      confirmDestructive,
      flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })),
      listVaultGitRepoArchives: vi.fn(async () => ({
        ok: true as const,
        archives: [],
        extracts: [{ name: 'archive.unpacked', path: '/archive.unpacked', updatedAt: '', size: 0, files: [] }],
      })),
      [platformMethod]: restore,
    } as unknown as PlatformApi)

    await makeSettingsGitArchiveActions('/vault')[action]('/archive.unpacked')

    expect(confirmDestructive).toHaveBeenCalledWith(restoreConfirmation(kind, '/archive.unpacked'))
    expect(restore).toHaveBeenCalledWith('/vault', '/archive.unpacked')
  })
})
