import nodePath from 'node:path'
import { hostPlatform } from './platform/host.ts'

/** The parts of `node:path` the vault-relative form needs (`path.win32` or `path.posix` in tests). */
export type VaultPathApi = Pick<typeof nodePath, 'relative' | 'isAbsolute' | 'basename' | 'sep'>

/**
 * Whether the `relative()` result `relativePath` names a path outside its root: `..`, a path
 * under `..`, or an absolute path (another drive on Windows). A name that only starts with two
 * dots, such as `..archive/a.md`, is inside (WN3).
 */
export function relativePathLeavesRoot(relativePath: string, pathApi: Pick<VaultPathApi, 'isAbsolute' | 'sep'> = nodePath) {
  return relativePath === '..' || relativePath.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relativePath)
}

/**
 * The vault-relative path of the file at `path` under `root`, with `/` separators on every
 * platform (PORT-1): the form of every queue path, queue change event (`relativePath`) and
 * index-service message, and of the paths git reports. A file outside `root` (a standalone
 * file whose queue is its folder) is named by its base name.
 */
export function relativeVaultMutationPath(root: string, path: string, pathApi: VaultPathApi = nodePath) {
  const relativePath = pathApi.relative(root, path)
  return relativePath && !relativePathLeavesRoot(relativePath, pathApi) ? relativePath.split(pathApi.sep).join('/') : pathApi.basename(path)
}

/**
 * The canonical root used when two vault paths are the same folder (PORT-1).
 * A Windows drive or UNC path uses win32 resolve. A POSIX absolute path stays
 * POSIX, so `/vaults/Alpha/` and `/vaults/Alpha` match on every platform
 * instead of gaining the current Windows drive. Anything else uses the host resolve.
 */
export function resolveComparableRoot(input: string): string {
  const trimmed = input.trim()
  if (hostPlatform() === 'win32') {
    if (/^[A-Za-z]:[\\/]/u.test(trimmed) || trimmed.startsWith('\\\\')) return nodePath.win32.resolve(trimmed)
    if (trimmed.startsWith('/')) return nodePath.posix.resolve(trimmed)
  }
  return nodePath.resolve(trimmed)
}
