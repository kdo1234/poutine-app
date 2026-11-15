import { basename, join, resolve } from 'node:path'
import type { IpcRegistrar, IpcResult } from '../src/platform/ipcChannels'
import { copyFilteredTree, FsError, type TreeCopyOptions, type TreeCopyProgress } from './atomicWrite'
import { withRepoWriteLock } from './repoWriteLock'
import { isVaultBackupCopiedPath } from './vaultBackupCopyFilter'

const maxFolderAttempts = 100

/**
 * Copy a vault into a new folder under `parent`.
 * The folder is `<vault name> backup <timestamp>`, then `-2`, `-3`, … when that
 * name already exists. An existing folder is never written into. A destination
 * inside the vault is refused before anything is created. The copy holds the vault's repo
 * write lock (SY12), so a LAN sync or an autocommit can't change `.git` halfway through it,
 * and keeps every file's mtime. `options` reports progress and can cancel (PF14): a cancelled
 * copy leaves no folder behind.
 */
export async function copyVaultToNewFolder(source: string, parent: string, timestamp: string, options: TreeCopyOptions = {}): Promise<string> {
  if (!/^[\w.-]+$/u.test(timestamp)) throw new Error('Backup folder timestamp is not a single path segment.')
  const from = resolve(source)
  return withRepoWriteLock(from, () => copyIntoNewFolder(from, resolve(parent), timestamp, options))
}

export type VaultBackupProgress = TreeCopyProgress

/** The backup did not finish because it was cancelled (nothing was kept). */
export class VaultBackupCancelledError extends Error {
  constructor() {
    super('The backup was cancelled. Nothing was kept.')
    this.name = 'VaultBackupCancelledError'
  }
}

const progressIntervalMs = 250
let runningBackup: AbortController | null = null

/**
 * File → Back Up Vault's one running copy (PF14): progress at most every 250 ms (and once at the
 * end), cancelled by `cancelVaultBackup`. A second backup while one runs is refused.
 */
export async function runVaultBackup(source: string, parent: string, timestamp: string, onProgress: (progress: VaultBackupProgress) => void, now: () => number = Date.now): Promise<string> {
  if (runningBackup) throw new Error('A vault backup is already running.')
  const controller = new AbortController()
  runningBackup = controller
  let last: VaultBackupProgress = { files: 0, bytes: 0 }
  let sentAt = 0
  try {
    const path = await copyVaultToNewFolder(source, parent, timestamp, {
      signal: controller.signal,
      onProgress(progress) {
        last = progress
        if (now() - sentAt < progressIntervalMs) return
        sentAt = now()
        onProgress(progress)
      },
    })
    onProgress(last)
    return path
  } catch (error) {
    if (controller.signal.aborted) throw new VaultBackupCancelledError()
    throw error
  } finally {
    runningBackup = null
  }
}

/** Cancels the running backup; false when none runs. */
export function cancelVaultBackup(): boolean {
  if (!runningBackup) return false
  runningBackup.abort()
  return true
}

/**
 * The one folder-copy channel (X#8). The name is a literal so the registration matches the table;
 * this file is that copy's owner, so the channel string stays here.
 */
export function registerVaultBackupIpc<E>(
  ipc: Pick<IpcRegistrar<E>, 'handle'>,
  backup: (event: E, root: string) => Promise<IpcResult<'app:backupVault'>>,
): void {
  ipc.handle('app:backupVault', backup)
}

async function copyIntoNewFolder(from: string, into: string, timestamp: string, options: TreeCopyOptions): Promise<string> {
  const stem = `${basename(from)} backup ${timestamp}`
  for (let attempt = 1; attempt <= maxFolderAttempts; attempt += 1) {
    const destination = join(into, attempt === 1 ? stem : `${stem}-${attempt}`)
    try {
      await copyFilteredTree(from, destination, isVaultBackupCopiedPath, options)
      return destination
    } catch (error) {
      if (error instanceof FsError && error.kind === 'exists') continue
      if (error instanceof FsError && error.code === 'EINVAL') {
        throw new Error('Choose a folder outside the vault. Nothing was written.', { cause: error })
      }
      throw error
    }
  }
  throw new Error('Unable to choose a new backup folder.')
}
