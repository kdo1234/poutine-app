/** Git repo backup, archive, restore and history types the platform API passes (Electron main, iOS PoutineVault). Split out of platformApi.ts: import these types from here, never through a re-export. */

import type { ObjectGitFailureReason } from '../domain/objectHistoryRestore'
import type { PoutineVaultArchiveOperationEvent } from './nativeContracts.generated'

/** The running backup or archive extract as one window sees it (iOS `PoutineVault` `archiveOperation`). */
export type VaultArchiveOperationEvent = PoutineVaultArchiveOperationEvent

type GitRepoArchiveFileEntry = {
  path: string
  updatedAt: string
  size: number
}

export type GitRepoArchiveEntry = {
  path: string
  name: string
  updatedAt: string
  size: number
  encrypted?: boolean
}

export type GitRepoExtractEntry = GitRepoArchiveEntry & {
  files: GitRepoArchiveFileEntry[]
}

/** A list that cannot be read rejects with its cause. */
export type GitRepoArchiveListResult = { ok: true; archives: GitRepoArchiveEntry[]; extracts: GitRepoExtractEntry[] }

/** A status that cannot be read rejects with its cause. */
export type GitRepoBackupStatusResult = {
  ok: true
  needsBackup: boolean
  latestCommitAt?: string
  latestCommit?: string
  latestArchiveAt?: string
  archiveCount: number
}

/** A backup, unpack, restore or folder pick the user cancelled. Every other failure rejects (R14). */
type GitRepoBackupCancelled = { ok: false; reason: 'cancelled' }

/** A saved backup archive or an unpacked backup folder. */
export type GitRepoArchiveSaved = { ok: true; path: string } | GitRepoBackupCancelled

export type GitRepoRestoreResult =
  | {
    ok: true
    backupPath?: string
    restoredCommit?: { hash: string; shortHash: string; committedAt: string; subject: string }
    /** SY3: the files the backup does not hold were moved (never deleted) to this sibling folder. */
    leftovers?: { folder: string; count: number }
  }
  | GitRepoBackupCancelled

/** Where backups go: the default folder beside the vault, iCloud Drive, a picked folder, or local storage (iOS). */
export type BackupFolderInfo = { path: string; type: 'default' | 'icloud' | 'custom' | 'local' }

export type BackupFolderPickResult = ({ ok: true } & BackupFolderInfo) | GitRepoBackupCancelled

export const defaultGitHistoryPageLimit = 100

export type GitHistoryPageRequest = {
  limit?: number
  cursor?: string
}

export type GitHistoryPage<TEntry> = {
  entries: TEntry[]
  nextCursor?: string
  hasMore: boolean
}

export type ObjectGitHistoryEntry = {
  revision: string
  shortRevision: string
  committedAt: string
  subject: string
  /** The file's path in this revision (before a rename, its old path). */
  relativePath: string
  /** This commit deleted the file: it has no version to show or restore (FR83). */
  deleted?: boolean
}

export type VaultGitHistoryEntry = {
  revision: string
  shortRevision: string
  committedAt: string
  author: string
  subject: string
  changedFiles: Array<{ status: string; path: string }>
}

export type ObjectGitResult<T> = ({ ok: true } & T) | { ok: false; reason: ObjectGitFailureReason; revision?: string; path?: string }

/** One version of a file from its history: its text, or a binary file's size (never decoded as text). */
export type ObjectGitVersion = { content: string } | { binary: { byteCount: number } }
