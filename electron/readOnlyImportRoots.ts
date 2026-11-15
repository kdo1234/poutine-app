import type { OpenDialogOptions } from 'electron'
import { resolve } from 'node:path'
import { pathHasGitDirectorySegment, realpathOfNearestExisting, UntrustedPathError } from './vaultPathTrust'

/**
 * Read-only grants (SEC-1): files picked in an open dialog (an attachment, an eval file).
 *
 * An open dialog grants its file here instead of main's writable standalone files (only a
 * save dialog grants those), so the renderer can read it (vault:readFile / vault:readFileIfPresent / vault:readFileTail /
 * vault:readBinaryFile / vault:fileExists) but every write, append, move and delete handler,
 * which only consult the trusted roots and save-dialog files, refuses it: picking a file to read
 * never makes it writable. Main's read handlers ask here first and otherwise require a vault the
 * sending window mounted (electron/vaultFileTarget.ts).
 */

export class ReadOnlyImportRoots {
  private readonly files = new Set<string>()

  /** A file picked in an open dialog: readable, never writable. */
  grantFile(path: string | null | undefined) {
    if (path?.trim()) this.files.add(resolve(path))
  }

  /** A file to read: a granted file, else null. */
  async grantedReadPath(path: unknown): Promise<string | null> {
    if (typeof path !== 'string' || !path.trim()) return null
    const resolved = resolve(path)
    if (!this.files.has(resolved)) return null
    if (pathHasGitDirectorySegment(await realpathOfNearestExisting(resolved))) throw new UntrustedPathError('Files inside a .git directory are not accessible.')
    return resolved
  }
}

/**
 * An open-file dialog's first path, granted read-only (SEC-1). A cancel grants nothing.
 * `properties` is always open-file: a directory picker must not come through here.
 */
export async function grantOpenDialogFile(
  importReadRoots: { grantFile: (filePath: string | null) => void },
  show: (options: OpenDialogOptions) => Promise<{ canceled: boolean; filePaths: readonly string[] }>,
  options: OpenDialogOptions,
): Promise<string | null> {
  const result = await show({ ...options, properties: ['openFile', 'dontAddToRecent'] })
  const filePath = result.canceled ? null : result.filePaths[0] ?? null
  importReadRoots.grantFile(filePath)
  return filePath
}
