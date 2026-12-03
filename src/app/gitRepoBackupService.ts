import { flushVaultForExport } from '../services/rendererVaultFlush'
import { gitRepoBackupNameSuffix, isGitRepoArchiveName, isGitRepoUnpackedBackupName } from '../domain/backupNames'
import { type GitRepoArchiveListResult, type GitRepoArchiveSaved, type GitRepoBackupStatusResult, type GitRepoRestoreResult } from '../platform/gitPlatformTypes'
import type { ConfirmDestructiveOptions, PlatformApi } from '../platform/platformApiTypes'
import { countLabelWithZero } from '../domain/listCounts'
import { displayHostPath } from '../domain/pathDisplay'
import { pathParentDir, slashPath } from '../domain/vaultPathIdentity'

/** The backup, unpack or restore that Settings runs, one at a time. */
export type GitArchiveOperation = 'backup' | 'extract' | 'restore' | 'restoreFresh'

/** Settings runs one: its progress while it runs, and a failure's cause as the error line (R14). Null when it failed. */
export type GitArchiveOperationRunner = <T>(
  operation: GitArchiveOperation,
  runningMessage: string,
  subscribe: ((callback: (data: { message: string }) => void) => () => void) | undefined,
  run: () => Promise<T>,
  fallbackError: string,
) => Promise<T | null>

/** R14: a cancel (the restore confirm, or Cancel during a run) is `cancelled`; every real failure rejects with its cause. */
export type GitRepoBackupService = {
  create(options?: { password?: string }): Promise<GitRepoArchiveSaved>
  status(options?: { sinceHours?: number }): Promise<GitRepoBackupStatusResult>
  list(): Promise<GitRepoArchiveListResult>
  extract(archivePath: string, options?: { password?: string }): Promise<GitRepoArchiveSaved>
  restore(extractPath: string, options?: { password?: string }): Promise<GitRepoRestoreResult>
  restoreFresh(extractPath: string, options?: { password?: string }): Promise<GitRepoRestoreResult>
  delete(itemPath: string): Promise<{ ok: true }>
  open(archivePath: string): Promise<{ ok: true }>
}

type BackupPlatformApi = Pick<
  PlatformApi,
  | 'backupVaultGitRepo'
  | 'gitRepoBackupStatus'
  | 'listVaultGitRepoArchives'
  | 'extractVaultGitRepoArchive'
  | 'restoreVaultGitRepoArchiveExtract'
  | 'restoreVaultGitRepoArchiveExtractFresh'
  | 'deleteVaultGitRepoItem'
  | 'openVaultGitRepoArchive'
  | 'confirmDestructive'
>

const unavailable = {
  create: 'Backups are not available in this version of the app.',
  status: 'Backup status is not available in this version of the app.',
  list: 'Browsing backups is not available in this version of the app.',
  extract: 'Unpacking backups is not available in this version of the app.',
  restore: 'Restoring backups is not available in this version of the app.',
  restoreFresh: 'Restoring a fresh copy of the vault history is not available in this version of the app.',
  delete: 'Deleting backups is not available in this version of the app.',
  open: 'Opening backups is not available in this version of the app.',
}

class PlatformGitRepoBackupAdapter implements GitRepoBackupService {
  protected readonly api: BackupPlatformApi | null | undefined
  protected readonly vaultPath: string

  constructor(
    api: BackupPlatformApi | null | undefined,
    vaultPath: string,
  ) {
    this.api = api
    this.vaultPath = vaultPath
  }

  async create(options?: { password?: string }) {
    if (!this.api?.backupVaultGitRepo) throw new Error(unavailable.create)
    await this.savedFor('backup-vault-git-repo')
    return options?.password ? this.api.backupVaultGitRepo(this.vaultPath, options) : this.api.backupVaultGitRepo(this.vaultPath)
  }

  async status(options?: { sinceHours?: number }) {
    if (!this.api?.gitRepoBackupStatus) throw new Error(unavailable.status)
    await this.savedFor('backup-status')
    return this.api.gitRepoBackupStatus(this.vaultPath, options)
  }

  async list() {
    if (!this.api?.listVaultGitRepoArchives) throw new Error(unavailable.list)
    return this.api.listVaultGitRepoArchives(this.vaultPath)
  }

  async extract(archivePath: string, options?: { password?: string }) {
    if (!this.api?.extractVaultGitRepoArchive) throw new Error(unavailable.extract)
    await this.findListedArchive(archivePath)
    return options?.password
      ? this.api.extractVaultGitRepoArchive(this.vaultPath, archivePath, options)
      : this.api.extractVaultGitRepoArchive(this.vaultPath, archivePath)
  }

  restore(extractPath: string, options?: { password?: string }) {
    return this.confirmedRestore('restore', extractPath, options)
  }

  restoreFresh(extractPath: string, options?: { password?: string }) {
    return this.confirmedRestore('restoreFresh', extractPath, options)
  }

  /** CW1: both restores ask first, always, in the platform's own dialog. */
  private async confirmedRestore(kind: 'restore' | 'restoreFresh', extractPath: string, options?: { password?: string }): Promise<GitRepoRestoreResult> {
    const run = kind === 'restore' ? this.api?.restoreVaultGitRepoArchiveExtract : this.api?.restoreVaultGitRepoArchiveExtractFresh
    if (!this.api || !run) throw new Error(unavailable[kind])
    await this.findListedExtract(extractPath)
    const { confirmed } = await this.api.confirmDestructive(restoreConfirmation(kind, extractPath))
    if (!confirmed) return { ok: false, reason: 'cancelled' }
    await this.savedFor(kind === 'restore' ? 'restore-vault-git-repo' : 'restore-vault-git-repo-fresh')
    return options?.password
      ? run.call(this.api, this.vaultPath, extractPath, { password: options.password })
      : run.call(this.api, this.vaultPath, extractPath)
  }

  async delete(itemPath: string) {
    if (!this.api?.deleteVaultGitRepoItem) throw new Error(unavailable.delete)
    await this.findListedArchiveOrExtract(itemPath)
    return this.api.deleteVaultGitRepoItem(this.vaultPath, itemPath)
  }

  async open(archivePath: string) {
    if (!this.api?.openVaultGitRepoArchive) throw new Error(unavailable.open)
    await this.findListedArchive(archivePath)
    return this.api.openVaultGitRepoArchive(this.vaultPath, archivePath)
  }

  /** Unsaved edits and pending commits are saved first; a failed save stops the operation with its cause. */
  private async savedFor(reason: string): Promise<void> {
    const saved = await flushVaultForExport(this.vaultPath, reason)
    if (!saved.ok) throw new Error(saved.reason)
  }

  private async findListedArchive(archivePath: string): Promise<void> {
    const archive = (await this.list()).archives.find((item) => item.path === archivePath)
    if (!archive || !isGitRepoArchiveName(archive.name)) throw new Error('Selected item is not a valid git repo archive in the backup directory.')
  }

  private async findListedExtract(extractPath: string): Promise<void> {
    const extract = (await this.list()).extracts.find((item) => item.path === extractPath)
    if (!extract || !isGitRepoUnpackedBackupName(extract.name)) throw new Error('Selected unpacked backup is not valid for this backup directory.')
  }

  private async findListedArchiveOrExtract(itemPath: string): Promise<void> {
    const list = await this.list()
    const archive = list.archives.find((item) => item.path === itemPath)
    if (archive && isGitRepoArchiveName(archive.name)) return
    const extract = list.extracts.find((item) => item.path === itemPath)
    if (extract && isGitRepoUnpackedBackupName(extract.name)) return
    throw new Error('Selected item is not a valid git repo archive or unpacked backup in this backup directory.')
  }
}

export class ElectronGitRepoBackupAdapter extends PlatformGitRepoBackupAdapter {}

export class CapacitorGitRepoBackupAdapter extends PlatformGitRepoBackupAdapter {}

export function createGitRepoBackupService(api: BackupPlatformApi | null | undefined, vaultPath: string): GitRepoBackupService {
  return new PlatformGitRepoBackupAdapter(api, vaultPath)
}

const backupStampPattern = /-git-repo-(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/u

/**
 * A user-facing name for a saved or unpacked backup: its date, never the
 * archive file name (`…-git-repo-260602-123456.tgz(.enc)`).
 */
/** SY16/SY17: what a restore keeps and what it can't, said before the user restores. */
export const restoreKeepsNote = 'Restore puts back each file and its executable bit. Other permissions (such as a private 0600 file) and empty folders are not kept. Files the backup does not hold are moved, never deleted, to a dated folder in the vault\'s .poutine/restore-leftovers, which is not synced or backed up; this device\'s settings and sync state stay.'

/** SY3: the line a finished restore adds when it moved files the backup does not hold. */
export function restoreLeftoversLine(leftovers: { folder: string; count: number } | undefined): string {
  if (!leftovers || leftovers.count === 0) return ''
  return ` Moved ${countLabelWithZero(leftovers.count, 'file')} the backup does not hold to ${leftovers.folder}.`
}

export function backupDisplayName(nameOrPath: string): string {
  const name = backupFileName(nameOrPath)
  const prefix = isGitRepoUnpackedBackupName(name) ? 'Unpacked backup' : 'Backup'
  const date = backupDateLabel(name)
  if (date) return `${prefix} from ${date}`
  return `${prefix} ${name.slice(0, name.length - gitRepoBackupNameSuffix(name).length)}`
}

/** CW10/CW1: the platform dialog that confirms deleting a backup file or an unpacked backup folder. */
export function backupDeleteConfirmation(nameOrPath: string): ConfirmDestructiveOptions {
  const unpacked = isGitRepoUnpackedBackupName(backupFileName(nameOrPath))
  return {
    title: `Delete ${backupDisplayName(nameOrPath)}?`,
    message: unpacked ? 'This unpacked backup folder is permanently deleted.' : 'This backup file is permanently deleted.',
    confirmTitle: 'Delete',
    cancelTitle: 'Cancel',
  }
}

function backupFileName(nameOrPath: string) {
  return nameOrPath.split(/[\\/]/u).pop() ?? nameOrPath
}

/** When a backup was made, from its file name's stamp; null when the name carries none. */
function backupDateLabel(nameOrPath: string): string | null {
  const stamp = backupStampPattern.exec(backupFileName(nameOrPath))
  if (!stamp) return null
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN, hour = Number.NaN, minute = Number.NaN, second = Number.NaN] = stamp.slice(1).map(Number)
  const date = new Date(2000 + year, month - 1, day, hour, minute, second)
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** CW1: what each restore asks before it replaces the vault (the copy of SWEEP 20 CW1). */
export function restoreConfirmation(kind: 'restore' | 'restoreFresh', extractPath: string) {
  const date = backupDateLabel(extractPath) ?? backupFileName(extractPath)
  return kind === 'restore'
    ? {
      title: 'Restore Vault From Backup?',
      message: `Poutine replaces this vault's notes and history with the backup from ${date}. A safety backup of the current vault is saved first.`,
      confirmTitle: 'Restore',
    }
    : {
      title: 'Restore Vault Without History?',
      message: `Poutine replaces this vault with the backup from ${date} and erases its change history. Object History will start over. A safety backup of the current vault is saved first.`,
      confirmTitle: 'Restore Without History',
    }
}

/** The folder a backup file was saved in (the file name itself is not shown). Windows shows backslashes; `path` itself is not rewritten. */
export function backupFolderLabel(path: string, platform: 'win32' | 'posix' = 'posix'): string {
  return displayHostPath(pathParentDir(slashPath(path)) || path, platform)
}
