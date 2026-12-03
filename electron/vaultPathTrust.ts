/**
 * Path trust for renderer-supplied file paths (used by main's
 * assertTrustedFilePath / assertTrustedVaultRoot).
 *
 * A path is trusted when it is an explicitly granted standalone file or lies
 * strictly inside a trusted root — never a trusted root itself (a delete or
 * move of "the file" at a vault's root would take the whole vault with its
 * `.git`), and never when any segment below that root is a `.git` directory (case-insensitive: macOS volumes usually are). The
 * renderer must not be able to write `.git/config`, hooks or refs, which
 * would let it run code or redirect sync through the main process's git.
 *
 * The lexical checks (`resolveTrustedFilePath`, `resolveTrustedVaultRoot`) run
 * first; the `…Real` variants main uses then repeat them on the realpath, so a
 * symlink inside a vault (a synced or renderer-made link, or a linked folder)
 * can't reach a file outside its root or inside `.git` (SEC-1). Writes also
 * refuse a target that is itself a link (`assertNotSymlink`).
 */
import { constants } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path'
import {
  UntrustedPathError,
  withoutMacOsRootSymlink,
} from './atomicWrite'
import { fileTailRange, fileTailText, type FileTail } from '../src/domain/vaultLogRetention'
import { pathIsInsideRoot } from './security'
import { errnoCode } from '../src/domain/errors'

export {
  UntrustedPathError,
  
  
  
  
  
  
  
} from './atomicWrite'

/** True for a path segment naming a git directory (`.git`, `.GIT`, …). */
export function isGitDirectorySegment(segment: string): boolean {
  return segment.toLowerCase() === '.git'
}

/** True when any segment of `path` (either separator) is a git directory. */
export function pathHasGitDirectorySegment(path: string): boolean {
  return path.split(/[\\/]+/u).some(isGitDirectorySegment)
}

/**
 * Resolve a renderer-supplied file path against the trusted roots and granted
 * standalone files, or throw UntrustedPathError.
 */
export function resolveTrustedFilePath(path: unknown, trustedRoots: readonly string[], standaloneFiles: ReadonlySet<string>): string {
  if (typeof path !== 'string' || !path.trim()) throw new UntrustedPathError('File path is not trusted by this app session.')
  const resolved = resolve(path)
  if (trustedRoots.some((candidate) => candidate && resolve(candidate) === resolved)) {
    throw new UntrustedPathError('A vault folder itself is not a file this app session can read or write.')
  }
  if ([...standaloneFiles].some((candidate) => resolve(candidate) === resolved)) {
    if (pathHasGitDirectorySegment(resolved)) throw new UntrustedPathError('Files inside a .git directory are not accessible.')
    return resolved
  }
  const root = trustedRoots.find((candidate) => candidate && pathIsInsideRoot(candidate, resolved))
  if (!root) throw new UntrustedPathError('File path is not trusted by this app session.')
  if (pathHasGitDirectorySegment(relative(resolve(root), resolved).split(sep).join('/'))) {
    throw new UntrustedPathError('Files inside a .git directory are not accessible.')
  }
  return resolved
}

/**
 * Resolve a renderer-supplied vault root, or throw UntrustedPathError. Only a
 * trusted root itself is a vault root — never a folder inside one: main
 * derives the backup folder (the root's parent), the git repository and the
 * watch scope from it, so a descendant would let the renderer plant a backup
 * archive or a repository config inside the vault and have main act on it.
 */
export function resolveTrustedVaultRoot(root: unknown, trustedRoots: readonly string[]): string {
  if (typeof root !== 'string' || !root.trim()) throw new UntrustedPathError('Vault path is not trusted by this app session.')
  const resolved = resolve(root)
  if (pathHasGitDirectorySegment(resolved)) throw new UntrustedPathError('Vault path is not trusted by this app session.')
  if (!trustedRoots.some((candidate) => candidate && resolve(candidate) === resolved)) throw new UntrustedPathError('Vault path is not trusted by this app session.')
  return resolved
}

/**
 * The realpath of `path`, or — for a file about to be created — the realpath
 * of its nearest existing ancestor joined with the rest.
 */
export async function realpathOfNearestExisting(path: string): Promise<string> {
  const missing: string[] = []
  let current = resolve(path)
  for (;;) {
    try {
      return join(await realpath(current), ...missing.reverse())
    } catch (error) {
      const code = errnoCode(error)
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      missing.push(basename(current))
      current = parent
    }
  }
}

/**
 * `resolveTrustedFilePath`, then the same checks on the realpath: the file
 * must resolve inside the (real) trusted root it lies in, with no `.git`
 * segment, and a granted standalone file must not resolve into a `.git`
 * directory. Returns the lexical path (callers relate it to the lexical root).
 */
export async function resolveTrustedFilePathReal(path: unknown, trustedRoots: readonly string[], standaloneFiles: ReadonlySet<string>): Promise<string> {
  const resolved = resolveTrustedFilePath(path, trustedRoots, standaloneFiles)
  const real = await realpathOfNearestExisting(resolved)
  if (standaloneFiles.has(resolved) && !trustedRoots.some((root) => root && pathIsInsideRoot(root, resolved))) {
    if (pathHasGitDirectorySegment(real)) throw new UntrustedPathError('Files inside a .git directory are not accessible.')
    for (const root of trustedRoots) {
      if (root && await realpathOfNearestExisting(root) === real) throw new UntrustedPathError('A vault folder itself is not a file this app session can read or write.')
    }
    return resolved
  }
  await assertRealPathInsideRoots(resolved, real, trustedRoots)
  return resolved
}

/** The realpath of `resolved` (already `real`) must stay inside the real root of a lexical root containing it, outside `.git`, and (a file) not be a root. */
async function assertRealPathInsideRoots(resolved: string, real: string, roots: readonly string[], options: { folder?: boolean } = {}): Promise<void> {
  const realRoots = new Map<string, string>()
  for (const root of roots) if (root) realRoots.set(root, await realpathOfNearestExisting(root))
  // A file never resolves to a root folder (its own or another one); `folder`: a folder to list may.
  if (!options.folder && [...realRoots.values()].includes(real)) throw new UntrustedPathError('A vault folder itself is not a file this app session can read or write.')
  for (const root of roots) {
    if (!root || !pathIsInsideRoot(root, resolved)) continue
    const realRoot = realRoots.get(root) ?? await realpathOfNearestExisting(root)
    if (!pathIsInsideRoot(realRoot, real)) continue
    if (pathHasGitDirectorySegment(relative(realRoot, real).split(sep).join('/'))) {
      throw new UntrustedPathError('Files inside a .git directory are not accessible.')
    }
    return
  }
  throw new UntrustedPathError('File path resolves outside its vault through a symbolic link.')
}

/** `resolveTrustedVaultRoot`, and the root's realpath must have no `.git` segment either. */
export async function resolveTrustedVaultRootReal(root: unknown, trustedRoots: readonly string[]): Promise<string> {
  const resolved = resolveTrustedVaultRoot(root, trustedRoots)
  if (pathHasGitDirectorySegment(await realpathOfNearestExisting(resolved))) throw new UntrustedPathError('Vault path is not trusted by this app session.')
  return resolved
}

const noFollowFlag = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
const directoryFlag = typeof constants.O_DIRECTORY === 'number' ? constants.O_DIRECTORY : 0

function sameInode(left: { dev: number | bigint; ino: number | bigint }, right: { dev: number | bigint; ino: number | bigint }) {
  return left.dev === right.dev && left.ino === right.ino
}

/**
 * Where the no-follow walk starts, and the segments under that directory.
 * A Windows drive (`C:\`) or UNC share (`\\server\share\`) is its own root.
 * Opening `\` and then joining the drive letter opens `D:\C:` when this
 * process's current directory is on D: (PORT-1). POSIX still starts at `/`.
 */
function noFollowWalk(resolved: string): { root: string; parts: string[] } {
  if (sep === '\\') {
    const drive = parse(resolved).root
    if (drive) return { root: drive, parts: resolved.slice(drive.length).split(/[\\/]+/u).filter(Boolean) }
  }
  return { root: sep, parts: resolved.split(sep).filter(Boolean) }
}

/**
 * Open `path` without trusting a symlink swapped in after a realpath check (SEC-1).
 *
 * Each directory is opened with `O_NOFOLLOW` where the OS has it, then its inode
 * is compared with a fresh `lstat` of that path. A swap that is still in place
 * is rejected and the new fd is closed unread. Node has no `openat`, so this
 * walks by path: a swap that is undone before the `lstat` can still win, and a
 * later `rename` by path is a separate open. The macOS root symlinks are resolved
 * first so a path under `/var` or `/tmp` can be opened; any other link is refused.
 */
export async function openNoFollow(path: string, options: { directory?: boolean } = {}): Promise<FileHandle> {
  const { root, parts } = noFollowWalk(withoutMacOsRootSymlink(path))
  let parent: FileHandle | null = await open(root, constants.O_RDONLY | directoryFlag)
  try {
    let built = root
    for (let index = 0; index < parts.length; index += 1) {
      const next = join(built, parts[index] ?? '')
      const last = index === parts.length - 1
      const parentStat = await parent.stat()
      const flags = constants.O_RDONLY | noFollowFlag | (!last || options.directory ? directoryFlag : 0)
      let child: FileHandle
      try {
        child = await open(next, flags)
      } catch (error) {
        // macOS reports a symlink opened with O_NOFOLLOW as ELOOP, or as ENOTDIR
        // when O_DIRECTORY is set too (the symlink itself is not a directory).
        const code = errnoCode(error)
        if (code === 'ELOOP' || (code === 'ENOTDIR' && flags & directoryFlag)) {
          throw new UntrustedPathError('Refusing to open through a symbolic link.')
        }
        throw error
      }
      let parentNow: { dev: number | bigint; ino: number | bigint }
      try {
        parentNow = await lstat(built)
      } catch (error) {
        await child.close()
        throw error
      }
      if (!sameInode(parentStat, parentNow)) {
        await child.close()
        throw new UntrustedPathError('A directory changed while the path was opened.')
      }
      await parent.close()
      parent = child
      built = next
    }
    const opened = parent
    parent = null
    return opened
  } finally {
    await parent?.close()
  }
}

/** Runs `read` on the fd `openNoFollow` returned for the real file behind `path`, then closes it. */
async function withRealFileNoFollow<T>(path: string, read: (handle: FileHandle) => Promise<T>): Promise<T> {
  const handle = await openNoFollow(await realpath(path))
  try {
    return await read(handle)
  } finally {
    await handle.close()
  }
}

/** Read the real file behind `path`. The bytes come from the fd `openNoFollow` returned. */
export async function readFileNoFollow(path: string): Promise<Buffer> {
  return withRealFileNoFollow(path, async (handle) => Buffer.from(await handle.readFile()))
}

/** The `lstat` of `path`, or null when it is absent; any other failure throws (READ-2). */
async function lstatOrNull(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (errnoCode(error) === 'ENOENT') return null
    throw error
  })
}

/** Whether anything (a file, a folder, a link) is at the path; rejects when it can't say. */
export async function pathExistsNoFollow(path: string): Promise<boolean> {
  return (await lstatOrNull(path)) !== null
}

/**
 * Whether `path` is a regular file, from an `fstat` of the fd `openNoFollow` returned (E5-4).
 * False only when the path is absent. A directory or a refused link throws, so the caller
 * treats that as unknown (READ-2). Does not read the file. The caller applies the same path
 * trust as a read before this.
 */
export async function regularFileExistsNoFollow(path: string): Promise<boolean> {
  try {
    return await withRealFileNoFollow(path, async (handle) => {
      const info = await handle.stat()
      if (!info.isFile()) {
        const error = new Error(`EISDIR: not a regular file, stat '${path}'`) as NodeJS.ErrnoException
        error.code = 'EISDIR'
        throw error
      }
      return true
    })
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false
    throw error
  }
}

/**
 * A bounded read of the real file behind `path` (shared/contracts/runtime-debug-log): only the
 * bytes {@link fileTailRange} names are read, from the fd `openNoFollow` returned.
 */
export async function readFileTailNoFollow(path: string, maxBytes: number): Promise<FileTail> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError('maxBytes must be a non-negative integer.')
  return withRealFileNoFollow(path, async (handle) => {
    const { size } = await handle.stat()
    const { start, truncated } = fileTailRange(size, maxBytes)
    const bytes = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start)
    return fileTailText(bytes.subarray(0, bytesRead), truncated)
  })
}

/** Open `path` with `openNoFollow` and close it. A symlink component is refused. */
export async function assertOpenedNoFollow(path: string): Promise<void> {
  const handle = await openNoFollow(path, { directory: true })
  await handle.close()
}

/**
 * Refuses when any existing component of `relativePath` under `root` is a symlink.
 * A missing component stops the walk: the caller may create it. `..` is refused.
 * The walk starts at `root`, so a macOS root symlink such as /var pointing at /private/var is not a hit.
 */
export async function assertPathInsideVaultHasNoSymlink(root: string, relativePath: string): Promise<void> {
  const parts = relativePath.split(/[\\/]/u).filter((part) => part && part !== '.')
  if (parts.some((part) => part === '..')) throw new UntrustedPathError('Refusing a path that leaves the vault.')
  let current = root
  for (const part of parts) {
    current = join(current, part)
    const stats = await lstatOrNull(current)
    if (!stats) return
    if (stats.isSymbolicLink()) throw new UntrustedPathError('Refusing to follow a symbolic link in the vault.')
  }
}

/** Like `assertPathInsideVaultHasNoSymlink`, but the final component may be a symlink, so removing it removes the link itself. */
export async function assertVaultAncestorsHaveNoSymlink(root: string, relativePath: string): Promise<void> {
  const parts = relativePath.split(/[\\/]/u).filter((part) => part && part !== '.')
  if (parts.some((part) => part === '..')) throw new UntrustedPathError('Refusing a path that leaves the vault.')
  if (parts.length <= 1) return
  await assertPathInsideVaultHasNoSymlink(root, parts.slice(0, -1).join('/'))
}

/** Writes never go through a link: a symlinked target is refused (SEC-1). A missing target is fine. */
export async function assertNotSymlink(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new UntrustedPathError('Refusing to write through a symbolic link.')
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error
  }
}
