import type { SqlConnection } from '../readModel/sqlConnection'
import { pathParentDir, slashPath } from '../../domain/vaultPathIdentity'

/**
 * What the device index's owner code (the writer, the readers, the app-local stores) needs of
 * the platform it runs on, so the same TypeScript runs on both owners (READ-6):
 * - the desktop's index service threads: `node:sqlite` and `node:fs` (`nodePlatform.ts`);
 * - the iOS owner's JavaScriptCore contexts: the native SQLite connections and file reads of
 *   that thread, through synchronous host functions (`jscPlatform.ts`, in the index bundle).
 * Everything is synchronous: each owner thread runs one command at a time.
 */

type DeviceIndexConnectionOptions = {
  /** A reader: the file is opened read-only (it must already exist, in WAL). */
  readOnly?: boolean
  /** False on the writer: the owner's dispatcher runs the checkpoints. */
  autoCheckpoint?: boolean
}

/** A vault file as read for indexing: its text, gone, or there but unreadable (READ-2: unreadable is not absent). */
export type VaultFileRead = { text: string } | { missing: true } | { error: string }

export type VaultFileSource = {
  /**
   * The file at absolute path `path` of the vault at `root` (SEC-1): a path whose real location
   * (every symlink resolved) is not inside the real `root` is an error, never read.
   */
  read(path: string, root: string): VaultFileRead
  /** Every file under `root` (absolute paths), skipping directories whose name starts with `.`. */
  list(root: string): string[]
  /** Whether `path` is an existing directory. */
  isDirectory(path: string): boolean
}

export type DeviceIndexPlatform = {
  openConnection(path: string, options?: DeviceIndexConnectionOptions): SqlConnection
  fileExists(path: string): boolean
  files: VaultFileSource
}

/**
 * A vault-relative path the index may read: no empty, `.` or `..` segment and not absolute
 * (SEC-1). Anything else is never joined to a vault root.
 */
export function isContainedVaultPath(relativePath: string) {
  const segments = slashPath(relativePath).split('/')
  return relativePath !== '' && !relativePath.startsWith('/') && segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/** The folder of `path`. */
export function indexPathFolder(path: string) {
  const normalized = slashPath(path)
  return pathParentDir(normalized) || '/'
}
