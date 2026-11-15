import { platformApi, corePlatformApi, platformMethod } from '../platform/platformApi'
import type { SettingsPanelProps } from '../components/SettingsPanel'
import { createGitRepoBackupService } from './gitRepoBackupService'
import { restoreLeftoversVaultPath } from '../domain/vaultWatch'
import { reportUiPromiseFailure } from './appNoticeStore'

export type SettingsGitArchiveActions = Pick<
  SettingsPanelProps,
  'onCreateGitArchive' | 'onListGitArchives' | 'onExtractGitArchive' | 'onRestoreGitArchiveExtract' | 'onRestoreGitArchiveExtractFresh' | 'onDeleteGitArchiveItem' | 'onOpenGitArchiveItem' | 'onShowRestoreLeftovers' | 'onPickBackupFolder' | 'onGetBackupFolderInfo' | 'onClearCustomBackupFolder' | 'onBackupProgress' | 'onExtractProgress' | 'onRestoreProgress' | 'onArchiveOperation' | 'onCancelBackupOperation'
>

export function makeSettingsGitArchiveActions(vaultPath: string): SettingsGitArchiveActions {
  const service = () => createGitRepoBackupService(platformApi(), vaultPath)
  return {
    onCreateGitArchive: async (options?: { password?: string }) => {
      return service().create(options)
    },
    onListGitArchives: async () => {
      return service().list()
    },
    onExtractGitArchive: async (archivePath: string, options?: { password?: string }) => {
      return service().extract(archivePath, options)
    },
    onRestoreGitArchiveExtract: async (extractPath: string, options?: { password?: string }) => {
      return service().restore(extractPath, options)
    },
    onRestoreGitArchiveExtractFresh: async (extractPath: string, options?: { password?: string }) => {
      return service().restoreFresh(extractPath, options)
    },
    onDeleteGitArchiveItem: async (itemPath: string) => {
      return service().delete(itemPath)
    },
    onOpenGitArchiveItem: async (itemPath: string) => {
      return service().open(itemPath)
    },
    // Show Leftovers after a restore: the platform's file reveal (the Mac's Finder), offered only where it has one.
    onShowRestoreLeftovers: platformMethod('revealVaultFile')
      ? async (folder: string) => {
        const path = restoreLeftoversVaultPath(vaultPath, folder)
        if (path) await platformMethod('revealVaultFile')?.(vaultPath, path).catch((error: unknown) => { reportUiPromiseFailure(error) })
      }
      : undefined,
    onPickBackupFolder: async () => {
      const api = platformApi()
      if (!api?.pickBackupFolder) throw new Error('Picking a backup folder is not available in this app build.')
      return api.pickBackupFolder()
    },
    onGetBackupFolderInfo: async () => {
      const api = platformApi()
      if (!api?.getBackupFolderInfo) return null
      return api.getBackupFolderInfo()
    },
    onClearCustomBackupFolder: async () => {
      const api = platformApi()
      if (!api?.clearCustomBackupFolder) return null
      return api.clearCustomBackupFolder()
    },
    onBackupProgress: (callback) => {
      const api = platformApi()
      if (!api?.onBackupProgress) return () => {}
      return api.onBackupProgress(callback)
    },
    onExtractProgress: (callback) => {
      const api = platformApi()
      if (!api?.onExtractProgress) return () => {}
      return api.onExtractProgress(callback)
    },
    onRestoreProgress: (callback) => {
      const api = platformApi()
      if (!api?.onRestoreProgress) return () => {}
      return api.onRestoreProgress(callback)
    },
    onArchiveOperation: (callback) => {
      const api = platformApi()
      if (!api?.onArchiveOperation) return () => {}
      return api.onArchiveOperation(callback)
    },
    onCancelBackupOperation: async () => {
      await corePlatformApi()?.cancelBackupOperation()
    },
  }
}
