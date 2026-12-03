/**
 * The one publisher of a file's bytes (path safety).
 *
 * A crash leaves the previous file or the whole new file. The mode is set on
 * the temp inode before it is published, so a reader never sees a world-readable
 * partial. A symlink is refused unless the caller passed `follow: 'inVault'`
 * and the target stays inside `root`. Ancestors are `lstat`ed. The temp is
 * opened with `O_NOFOLLOW|O_EXCL`. Node has no `openat` (SEC-1): a symlink
 * swapped into an ancestor and removed before the `lstat` can still win, and
 * the final `rename` is by path. `rename` replaces a directory entry and does
 * not follow a final symlink; the check immediately before it refuses a link
 * we can still see.
 *
 * A short write is not success. `writeAllSync` loops until every requested byte
 * is written, treats a zero-byte return as `ENOSPC`, and the publishers check
 * the file size before they rename. This module is the filesystem owner: vault
 * writes, appends, copies, mode changes, no-replace moves, deletes, truncating
 * handles, replacing streams, and exclusive owner-only streams go through it. Renderer and
 * preload code reach it over IPC. The Swift publisher is
 * `VaultPathContainment.writeAtomically` (item 54 moves that onto
 * `NSFileCoordinator`).
 *
 * Scripts import this module by its `.ts` path. Node strips the types. It has
 * no relative imports, so that load does not depend on extensionless resolution.
 */
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  accessSync,
  chmodSync,
  closeSync,
  copyFileSync,
  createWriteStream,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  lutimesSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
  type WriteStream,
} from 'node:fs'
import { chmod, cp, open, readdir, rm, stat, unlink, type FileHandle } from 'node:fs/promises'
import path, { basename, dirname, isAbsolute, join, relative, resolve, sep, type PlatformPath } from 'node:path'
import { backoffDelayMs, mayRetry, type BackoffPolicy } from '../src/domain/backoff.ts'
import { errorMessage, errnoCode } from '../src/domain/errors.ts'
import { hostPlatform } from './platform/host.ts'

/** Same rule as `pathIsInsideRoot` in `electron/security.ts` (`relativePathLeavesRoot`, WN3). Inlined so this file has no relative import (soak scripts load it with Node's type stripper). */
function pathIsInsideRoot(root: string, target: string): boolean {
  if (!root || !target) return false
  const rootPath = resolve(root)
  const targetPath = resolve(target)
  const relativePath = relative(rootPath, targetPath)
  return relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
}

export class UntrustedPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UntrustedPathError'
  }
}

export type FsErrorKind = 'noSpace' | 'permission' | 'exists' | 'changedExternally' | 'notFound' | 'io'

/** A filesystem failure with a stable kind. `code` stays the errno string callers and the clear-text mapper already match. */
export class FsError extends Error {
  readonly kind: FsErrorKind
  readonly code: string

  constructor(kind: FsErrorKind, code: string, message: string) {
    super(message)
    this.name = 'FsError'
    this.kind = kind
    this.code = code
  }
}

function fsKind(code: string): FsErrorKind {
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'noSpace'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'permission'
  if (code === 'EEXIST') return 'exists'
  if (code === 'ENOENT') return 'notFound'
  return 'io'
}

export type WriteFileAtomicOptions = {
  /** Permission bits on the published inode. Default `0o600`. */
  mode?: number
  /** fsync the file before publish. Default true. The parent directory is synced best-effort after. */
  fsync?: boolean
  /**
   * `inVault` follows a symlink only when the resolved path stays inside `root`.
   * The default refuses every symlink, including one whose target stays inside.
   */
  follow?: 'inVault'
  /** Required with `follow: 'inVault'`. */
  root?: string
  /** Fail with `EEXIST` when the destination already exists. Publish is a `link`, which does not replace. */
  exclusive?: boolean
  /** Temp directory inside a vault (same volume), created create-only (`ensureDirectoryInsideVault`). A failed create falls back to a sibling temp. */
  tempDirectory?: { root: string; relativePath: string }
  /** Runs after the temp file is complete and before it is published. */
  beforeRename?: (tempPath: string) => void | Promise<void>
  /** When the destination is a regular file, keep its permission bits. */
  preserveMode?: boolean
  /** When the destination exists, require write permission (`EACCES` otherwise), matching an in-place write. */
  requireWritableTarget?: boolean
  /**
   * When `rename` fails because the parent directory is not writable, truncate the existing file
   * with `O_NOFOLLOW`. A sharing-violation `EPERM` while the parent is still writable is not this.
   */
  inPlaceWhenParentUnwritable?: boolean
  /** Test seam for the wait between EPERM/EBUSY rename retries. Production waits `backoffDelayMs(sharingViolationRetry, attempt)`. Sync callers must not return a promise. */
  sharingViolationWait?: (ms: number) => void | Promise<void>
  /** Create missing parent directories. Default true. */
  createParents?: boolean
}

const noFollowFlag = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
const directoryFlag = typeof constants.O_DIRECTORY === 'number' ? constants.O_DIRECTORY : 0

const macOsRootSymlinkTargets: Record<string, string> = {
  '/var': '/private/var',
  '/tmp': '/private/tmp',
  '/etc': '/private/etc',
}

function errno(code: string, message: string): FsError {
  return new FsError(fsKind(code), code, message)
}

function rethrowAsFsError(error: unknown): never {
  if (error instanceof FsError || error instanceof UntrustedPathError) throw error
  const code = errnoCode(error)
  if (!code) throw error
  const message = errorMessage(error)
  throw new FsError(fsKind(code), code, message)
}

type FileWriter = (fd: number, buffer: Buffer, offset: number, length: number) => number

const defaultFileWriter: FileWriter = (fd, buffer, offset, length) => writeSync(fd, buffer, offset, length)

/** Fault-injection seam. Production writes call `writeSync`. */
let fileWriter: FileWriter = defaultFileWriter

export function installFileWriterForTests(write: FileWriter | null): void {
  fileWriter = write ?? defaultFileWriter
}

/** Fault-injection seam for a volume without hard links (exFAT, FAT, SMB). Production calls `linkSync`. */
let hardLink: (existing: string, link: string) => void = linkSync

export function installHardLinkForTests(link: ((existing: string, link: string) => void) | null): void {
  hardLink = link ?? linkSync
}

/** Fault-injection seam for a publish `rename` and for `renamePathSync`. Production calls `renameSync`. */
let renameOverride: ((from: string, to: string) => void) | null = null

export function installRenameForTests(rename: ((from: string, to: string) => void) | null): void {
  renameOverride = rename
}

/** Fault-injection seam for the parent-writability check. Production calls `accessSync`. */
let accessCheck: (path: string, mode?: number) => void = accessSync

export function installAccessForTests(access: ((path: string, mode?: number) => void) | null): void {
  accessCheck = access ?? accessSync
}

/** Fault-injection seam. Production calls `fsyncSync`. */
let fsyncFdImpl: (fd: number) => void = fsyncSync

export function installFsyncForTests(fsync: ((fd: number) => void) | null): void {
  fsyncFdImpl = fsync ?? fsyncSync
}

function fsyncFd(fd: number): void {
  fsyncFdImpl(fd)
}

/** EPERM/EBUSY from a rename another process still holds (WN10). Every rename in this file uses it. */
export const sharingViolationRetry: BackoffPolicy = { retries: 3, baseMs: 25, growth: 'constant' }

const sharingViolationCodes = new Set(['EPERM', 'EBUSY'])

function sleepMsSync(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function defaultSharingWaitSync(ms: number): void {
  sleepMsSync(ms)
}

function defaultSharingWait(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function syncSharingWait(wait: WriteFileAtomicOptions['sharingViolationWait']): (ms: number) => void {
  if (!wait) return defaultSharingWaitSync
  return (ms) => {
    const pending = wait(ms)
    if (typeof pending === 'object' && pending !== null && 'then' in pending) {
      throw new Error('writeFileAtomicSync sharingViolationWait must be synchronous.')
    }
  }
}

/** Retries `run` when it fails with EPERM or EBUSY. The wait blocks the caller. */
function retrySharingViolationSync(run: () => void, wait: (ms: number) => void = defaultSharingWaitSync): void {
  let done = 0
  for (;;) {
    try {
      run()
      return
    } catch (error) {
      const code = errnoCode(error)
      if (!code || !sharingViolationCodes.has(code) || !mayRetry(sharingViolationRetry, done)) throw error
      wait(backoffDelayMs(sharingViolationRetry, done))
      done += 1
    }
  }
}

/** Retries `run` when it fails with EPERM or EBUSY. */
async function retrySharingViolation(run: () => Promise<void>, wait: (ms: number) => void | Promise<void> = defaultSharingWait): Promise<void> {
  let done = 0
  for (;;) {
    try {
      await run()
      return
    } catch (error) {
      const code = errnoCode(error)
      if (!code || !sharingViolationCodes.has(code) || !mayRetry(sharingViolationRetry, done)) throw error
      await wait(backoffDelayMs(sharingViolationRetry, done))
      done += 1
    }
  }
}

/** A link refused because the volume has no hard links: macOS exFAT and SMB say ENOTSUP, Linux FAT EPERM (WN4). */
function volumeHasNoHardLinks(error: unknown): boolean {
  const code = errnoCode(error)
  return code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'EPERM'
}

/** Throws `EEXIST` unless nothing, not even a dangling symlink, is at `path`. */
function assertPathAbsent(path: string): void {
  try {
    lstatSync(path)
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return
    throw error
  }
  throw new FsError('exists', 'EEXIST', 'Refusing to replace an existing path.')
}

/**
 * Publish `temp` at `destination` only when `destination` is absent, on a volume without hard
 * links (WN4): the name is claimed with `O_CREAT|O_EXCL`, so a racing creator gets `EEXIST`,
 * then the complete temp is renamed over the empty claim.
 */
function publishByExclusiveClaim(temp: string, destination: string): void {
  closeSync(openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag, 0o600))
  try {
    renameCheckedSync(temp, destination)
  } catch (error) {
    rmSync(destination, { force: true })
    throw error
  }
}

/**
 * Write every byte of `bytes` at the fd's current position. A zero-byte return
 * is `ENOSPC` (a full disk often comes back as a short count, not a throw).
 * Callers that publish a whole file also check `fstat` against `bytes.length`.
 */
export function writeAllSync(fd: number, bytes: Buffer): void {
  let offset = 0
  while (offset < bytes.length) {
    let wrote: number
    try {
      wrote = fileWriter(fd, bytes, offset, bytes.length - offset)
    } catch (error) {
      rethrowAsFsError(error)
    }
    if (wrote <= 0) throw new FsError('noSpace', 'ENOSPC', `short write: 0 of ${bytes.length} bytes`)
    offset += wrote
  }
}

function assertCompleteFile(fd: number, bytes: Buffer): void {
  const size = fstatSync(fd).size
  if (size !== bytes.length) {
    throw new FsError('io', 'EIO', `short write: file is ${size} bytes, requested ${bytes.length}`)
  }
}

/** `/var`, `/tmp`, and `/etc` are symlinks to `/private/…` on macOS. Follow only that exact root link. */
export function withoutMacOsRootSymlink(
  path: string,
  fs: { stat?: (filePath: string) => LinkInfo; readlink?: (filePath: string) => string } = {},
): string {
  const resolved = resolve(path)
  const match = /^\/(var|tmp|etc)(?=\/|$)/u.exec(resolved)
  if (!match) return resolved
  const link = `/${match[1]}`
  let info: { isSymbolicLink: () => boolean }
  try {
    info = (fs.stat ?? lstatSync)(link)
  } catch {
    // best-effort: a root symlink that cannot be stated is left unchanged
    return resolved
  }
  if (!info.isSymbolicLink()) return resolved
  let target: string
  try {
    target = resolve(sep, (fs.readlink ?? readlinkSync)(link))
  } catch {
    // best-effort: a root symlink that cannot be read is left unchanged
    return resolved
  }
  if (target !== macOsRootSymlinkTargets[link]) return resolved
  return `${target}${resolved.slice(link.length)}`
}

type LinkInfo = { isSymbolicLink: () => boolean; isDirectory?: () => boolean }

type SymlinkWalkDeps = {
  /** Defaults to `lstatSync`. Tests pass a fake that records the path.win32 walk. */
  stat?: (filePath: string) => LinkInfo
  /** Defaults to `readlinkSync`. Reads the macOS root links (`/tmp` to `/private/tmp`). */
  readlink?: (filePath: string) => string
  /** Defaults to the platform path. Tests pass `path.win32` to replica the Windows walk. */
  pathApi?: PlatformPath
}

/**
 * One lstat path per component under the root prefix. Splitting on `sep` and
 * joining makes `path.win32` build drive-relative `C:.` / `C:Users` and UNC
 * `\nas\share`. Those lstat as ENOENT, so the symlink refusal never runs (WN7).
 */
function symlinkComponentPaths(normalized: string, pathApi: PlatformPath): string[] {
  const root = pathApi.parse(normalized).root
  const parts = normalized.slice(root.length).split(pathApi.sep).filter(Boolean)
  const targets: string[] = []
  let current = root
  for (const part of parts) {
    if (current.length === 0) current = part
    else if (current.endsWith(pathApi.sep)) current = `${current}${part}`
    else current = `${current}${pathApi.sep}${part}`
    targets.push(current)
  }
  return targets
}

/** Throws when an existing component is a symlink. A missing tail is allowed (the caller may create it). */
export function assertNoSymlinkComponent(filePath: string, deps?: SymlinkWalkDeps): void {
  const pathApi = deps?.pathApi ?? path
  const stat = deps?.stat ?? ((candidate: string) => lstatSync(candidate))
  const normalized = pathApi === path ? withoutMacOsRootSymlink(filePath, { stat: deps?.stat, readlink: deps?.readlink }) : pathApi.resolve(filePath)
  const components = symlinkComponentPaths(normalized, pathApi)
  for (let index = 0; index < components.length; index += 1) {
    const current = components[index]
    if (current === undefined) continue
    let info: LinkInfo
    try {
      info = stat(current)
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return
      throw error
    }
    if (info.isSymbolicLink()) throw new UntrustedPathError('Refusing to write through a symbolic link.')
    // Windows lstat of `file/child` is ENOENT when `file` is a file, so the missing-tail
    // return above never sees ENOTDIR. A non-directory with a component after it is that case.
    if (index < components.length - 1 && info.isDirectory && !info.isDirectory()) {
      throw errno('ENOTDIR', 'ENOTDIR: not a directory')
    }
  }
}

function realpathOfNearestExisting(path: string): string {
  const missing: string[] = []
  let current = resolve(path)
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse())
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

/** `path` after symlinks resolve. A missing tail stays on the nearest real parent. Throws when a parent cannot be read. */
export function resolvedPath(path: string): string {
  return realpathOfNearestExisting(path)
}

function destinationFor(path: string, options: WriteFileAtomicOptions): string {
  const lexical = resolve(path)
  if (options.follow !== 'inVault') {
    assertNoSymlinkComponent(lexical)
    return lexical
  }
  if (!options.root) throw new UntrustedPathError('follow: inVault requires a root.')
  let real: string
  try {
    real = realpathOfNearestExisting(lexical)
  } catch {
    throw new UntrustedPathError('Refusing to follow a symbolic link out of the vault.')
  }
  const root = realpathOfNearestExisting(options.root)
  if (!pathIsInsideRoot(root, real)) throw new UntrustedPathError('Refusing to follow a symbolic link out of the vault.')
  assertNoSymlinkComponent(real)
  return real
}

type Prepared = { destination: string; fileMode: number; exists: boolean }

function prepare(path: string, options: WriteFileAtomicOptions): Prepared {
  const destination = destinationFor(path, options)
  const requested = options.mode ?? 0o600
  let existingMode: number | null = null
  let exists = false
  try {
    const info = lstatSync(destination)
    if (info.isSymbolicLink()) throw new UntrustedPathError('Refusing to write through a symbolic link.')
    if (!info.isFile()) throw errno('EISDIR', 'Refusing to replace a directory.')
    exists = true
    existingMode = info.mode & 0o777
    if (options.exclusive) throw errno('EEXIST', 'file exists')
    if (options.requireWritableTarget) accessSync(destination, constants.W_OK)
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error
  }
  if (options.createParents !== false) mkdirSync(dirname(destination), { recursive: true })
  return {
    destination,
    fileMode: options.preserveMode && existingMode !== null ? existingMode : requested,
    exists,
  }
}

/**
 * The temp name of an atomic write: fixed-length and free of the destination's name (WN1), so any
 * name the file system accepts can be rewritten. A dot file, so watchers and listings skip it.
 */
function atomicTempName(): string {
  return `.ptmp-${process.pid}-${randomBytes(6).toString('hex')}`
}

/** The writer pid of an atomic-write temp name (see atomicTempName), or null for any other name. */
export function atomicTempWriterPid(name: string): number | null {
  const match = /^\.ptmp-(\d+)-[0-9a-f]{12}$/u.exec(name)
  return match ? Number(match[1]) : null
}

function tempPath(destination: string, tempDirectory: WriteFileAtomicOptions['tempDirectory']): string {
  if (tempDirectory) {
    try {
      const directory = ensureDirectoryInsideVault(tempDirectory.root, tempDirectory.relativePath)
      return join(directory, atomicTempName())
    } catch {
      // best-effort: fall back to a sibling. The publish is still a rename on the destination's volume.
    }
  }
  return join(dirname(destination), atomicTempName())
}

/** Windows rename will not replace a read-only file. The write bit is that attribute (WN10 is a sharing violation, not this). */
function allowWindowsReplace(path: string): void {
  if (hostPlatform() !== 'win32') return
  let mode: number
  try {
    mode = statSync(path).mode
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return
    throw error
  }
  if ((mode & 0o200) !== 0) return
  chmodSync(path, mode | 0o200)
}

function parentDirectoryIsWritable(directory: string): boolean {
  try {
    accessCheck(directory, constants.W_OK)
    return true
  } catch (error) {
    const code = errnoCode(error)
    // Unknown is not "unwritable": the caller must not truncate the file in place (READ-2).
    return code !== 'EACCES' && code !== 'EPERM'
  }
}

function fsyncDirectoryBestEffort(directory: string): void {
  let fd: number | null = null
  try {
    fd = openSync(directory, constants.O_RDONLY | directoryFlag)
    fsyncFd(fd)
  } catch {
    // best-effort: the bytes are already published. A read-only parent (a supported save) cannot be synced.
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {
        // best-effort: closing a directory fd that is already closed
      }
    }
  }
}

function writeInPlaceNoFollow(path: string, bytes: Buffer, mode: number, fsyncFile: boolean): void {
  // O_CREAT: Windows rejects O_WRONLY|O_TRUNC on an existing file (EINVAL). The file is already there.
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | noFollowFlag, mode)
  try {
    writeAllSync(fd, bytes)
    assertCompleteFile(fd, bytes)
    if (fsyncFile) fsyncFd(fd)
  } finally {
    closeSync(fd)
  }
}

function publishTemp(
  temp: string,
  prepared: Prepared,
  bytes: Buffer,
  options: WriteFileAtomicOptions,
): void {
  const { destination, fileMode, exists } = prepared
  try {
    const info = lstatSync(destination)
    if (info.isSymbolicLink()) throw new UntrustedPathError('Refusing to write through a symbolic link.')
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error
  }
  if (options.exclusive) {
    try {
      if (!linkedNoReplace(temp, destination)) publishByExclusiveClaim(temp, destination)
    } finally {
      rmSync(temp, { force: true })
    }
    fsyncDirectoryBestEffort(dirname(destination))
    return
  }
  try {
    if (exists) allowWindowsReplace(destination)
    if (renameOverride) renameOverride(temp, destination)
    else renameSync(temp, destination)
  } catch (error) {
    const code = errnoCode(error)
    rmSync(temp, { force: true })
    // In place only when the parent itself cannot be written. EPERM from a file another
    // process still has open must not truncate the destination (WN10).
    if ((code === 'EACCES' || code === 'EPERM') && options.inPlaceWhenParentUnwritable && exists && !parentDirectoryIsWritable(dirname(destination))) {
      writeInPlaceNoFollow(destination, bytes, fileMode, options.fsync !== false)
      return
    }
    throw error
  }
  fsyncDirectoryBestEffort(dirname(destination))
}

function writeTemp(temp: string, bytes: Buffer, fileMode: number, fsyncFile: boolean): void {
  assertNoSymlinkComponent(temp)
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag, fileMode)
  try {
    writeAllSync(fd, bytes)
    assertCompleteFile(fd, bytes)
    if (fsyncFile) fsyncFd(fd)
  } finally {
    closeSync(fd)
  }
}

/** Prepares the destination and writes the temp file (mode applied); both publish paths start here. `onTemp` sees the temp path before the write so a failure can remove it. */
function stageTemp(path: string, bytes: Buffer, options: WriteFileAtomicOptions, onTemp: (temp: string) => void): { prepared: Prepared; temp: string } {
  const prepared = prepare(path, options)
  const temp = tempPath(prepared.destination, options.tempDirectory)
  onTemp(temp)
  writeTemp(temp, bytes, prepared.fileMode, options.fsync !== false)
  if (options.preserveMode) {
    const created = statSync(temp)
    if ((created.mode & 0o777) !== prepared.fileMode) chmodSync(temp, prepared.fileMode)
  }
  return { prepared, temp }
}

/**
 * Publish `data` at `path`. Sync callers (settings, leases, secret files) use this.
 * `beforeRename` must not return a promise; `writeFileAtomic` awaits one.
 */
function writeFileAtomicSyncOnce(path: string, data: string | Buffer, options: WriteFileAtomicOptions = {}): void {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  let temp: string | undefined
  try {
    const staged = stageTemp(path, bytes, options, (created) => { temp = created })
    const prepared = staged.prepared
    temp = staged.temp
    const pending = options.beforeRename?.(temp)
    if (pending && typeof pending.then === 'function') {
      throw new Error('writeFileAtomicSync beforeRename must be synchronous.')
    }
    publishTemp(temp, prepared, bytes, options)
  } catch (error) {
    if (temp !== undefined) rmSync(temp, { force: true })
    if (errnoCode(error) === 'EXDEV' && options.tempDirectory) {
      writeFileAtomicSync(path, data, { ...options, tempDirectory: undefined })
      return
    }
    rethrowAsFsError(error)
  }
}

/** `writeFileAtomicSync`, awaiting `beforeRename`. */
async function writeFileAtomicOnce(path: string, data: string | Buffer, options: WriteFileAtomicOptions = {}): Promise<void> {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  let temp: string | undefined
  try {
    const staged = stageTemp(path, bytes, options, (created) => { temp = created })
    const prepared = staged.prepared
    temp = staged.temp
    await options.beforeRename?.(temp)
    publishTemp(temp, prepared, bytes, options)
  } catch (error) {
    if (temp !== undefined) rmSync(temp, { force: true })
    if (errnoCode(error) === 'EXDEV' && options.tempDirectory) {
      await writeFileAtomic(path, data, { ...options, tempDirectory: undefined })
      return
    }
    rethrowAsFsError(error)
  }
}

/** Publish `data` at `path`. Sync callers (settings, leases, secret files) use this. `beforeRename` must not return a promise. */
export function writeFileAtomicSync(path: string, data: string | Buffer, options: WriteFileAtomicOptions = {}): void {
  retrySharingViolationSync(() => writeFileAtomicSyncOnce(path, data, options), syncSharingWait(options.sharingViolationWait))
}

/** `writeFileAtomicSync`, awaiting `beforeRename`. An EPERM or EBUSY rename is retried; the previous file stays until one lands. */
export async function writeFileAtomic(path: string, data: string | Buffer, options: WriteFileAtomicOptions = {}): Promise<void> {
  await retrySharingViolation(() => writeFileAtomicOnce(path, data, options), options.sharingViolationWait)
}

/** Claim a new file at `path`. A symlink component is refused. An existing name throws `FsError` (`exists`). */
function openNewFile(path: string, mode: number): number {
  assertNoSymlinkComponent(path)
  try {
    return openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag, mode)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/**
 * Create `path` with `O_EXCL|O_NOFOLLOW`. Throws `EEXIST` when the name is taken. Does not replace.
 * The file is fsynced, then its parent directory is synced best-effort (as `writeFileAtomic`).
 * A failed file fsync throws and removes the new file. A failed directory sync does not fail the call.
 */
export function createExclusiveSync(path: string, data: string | Buffer = '', mode = 0o600): void {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  const fd = openNewFile(path, mode)
  try {
    writeAllSync(fd, bytes)
    assertCompleteFile(fd, bytes)
    fsyncFd(fd)
  } catch (error) {
    try { closeSync(fd) } catch {
      // best-effort: closing a file whose write already failed, which the caller receives
    }
    rmSync(path, { force: true })
    rethrowAsFsError(error)
  }
  closeSync(fd)
  fsyncDirectoryBestEffort(dirname(path))
}

/**
 * Fsync the new file, then its parent (best-effort, as `writeFileAtomic`).
 * A failed file fsync throws. The directory sync never does.
 */
function syncExclusiveOwnerFile(fd: number, directory: string): void {
  try {
    fsyncFd(fd)
  } catch (error) {
    rethrowAsFsError(error)
  }
  fsyncDirectoryBestEffort(directory)
}

/**
 * A new owner-only file for a caller that streams the bytes (a backup archive).
 * The name is claimed exclusively and the mode is `0o600`. Before `finish`, the
 * file is fsynced and its parent directory is synced best-effort. A failed file
 * fsync errors the stream and `finish` is not emitted. Closing the stream closes
 * the descriptor. An existing name throws `FsError` (`exists`) and is left unchanged.
 */
export function openExclusiveOwnerWriteStream(path: string): WriteStream {
  const fd = openNewFile(path, 0o600)
  try {
    fchmodSync(fd, 0o600)
  } catch (error) {
    try { closeSync(fd) } catch {
      // best-effort: closing a file whose mode change already failed, which the caller receives
    }
    try { removePathSync(path) } catch {
      // best-effort: removing a file whose mode change already failed, which the caller receives
    }
    rethrowAsFsError(error)
  }
  const directory = dirname(path)
  const stream = createWriteStream(path, { fd, autoClose: true })
  // Writable calls `_final` after the bytes are written and before `finish`.
  stream._final = (callback) => {
    try {
      syncExclusiveOwnerFile(fd, directory)
      callback()
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)))
    }
  }
  return stream
}

/** Move a path's own mtime. A symlink is not followed, so the touch cannot land on its target. */
export function touchPathMtimeSync(path: string, when: Date): void {
  lutimesSync(path, when, when)
}

/** One rename with the symlink checks and no retry. The exclusive claim uses this; `writeFileAtomic` retries the whole publish. */
function renameCheckedSync(from: string, to: string): void {
  assertNoSymlinkComponent(dirname(from))
  assertNoSymlinkComponent(dirname(to))
  renameSync(from, to)
}

/**
 * `rename` of a directory entry. Ancestors are refused when they are symlinks.
 * The final component is the entry being moved, so a symlink there is renamed, not followed.
 * EPERM and EBUSY are retried (`sharingViolationRetry`).
 */
export function renamePathSync(from: string, to: string): void {
  const rename = (): void => {
    assertNoSymlinkComponent(dirname(from))
    assertNoSymlinkComponent(dirname(to))
    if (renameOverride) renameOverride(from, to)
    else renameSync(from, to)
  }
  retrySharingViolationSync(rename)
}

export async function renamePath(from: string, to: string): Promise<void> {
  await Promise.resolve()
  renamePathSync(from, to)
}

/** Publish a file that already exists at `temp` (a finished render). A symlink destination is refused. EPERM and EBUSY are retried. */
export function publishExistingSync(temp: string, destination: string): void {
  assertNoSymlinkComponent(destination)
  allowWindowsReplace(destination)
  retrySharingViolationSync(() => renameSync(temp, destination))
}

/** Hard-link `existing` as `link` (EEXIST and an unsupported volume surface to the caller). Neither path may pass through a symlink. */
export function hardLinkSync(existing: string, link: string): void {
  assertNoSymlinkComponent(existing)
  assertNoSymlinkComponent(link)
  linkSync(existing, link)
}

/** Open the final component read-only without following it. Ancestors that are symlinks are refused. */
export function openReadNoFollowSync(path: string): number {
  assertNoSymlinkComponent(path)
  return openSync(path, constants.O_RDONLY | noFollowFlag)
}

/** Append `data`, writing every byte. A zero-byte return throws `ENOSPC` and does not report success. */
export function appendBytesSync(path: string, data: string | Buffer, mode = 0o644): void {
  appendThroughOwner(path, constants.O_WRONLY, mode, () => (typeof data === 'string' ? Buffer.from(data) : data))
}

/**
 * Append one JSONL line (`line` ends in a newline), every byte. A file that ends mid-line (an
 * append torn by a crash or a full disk) gets a newline first, so this line stays whole (SD6).
 */
export function appendLineSync(path: string, line: string, mode = 0o644): void {
  appendThroughOwner(path, constants.O_RDWR, mode, (fd) => {
    const size = fstatSync(fd).size
    const last = Buffer.alloc(1)
    const endsMidLine = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
    return Buffer.from(endsMidLine ? `\n${line}` : line)
  })
}

function appendThroughOwner(path: string, access: number, mode: number, bytesFor: (fd: number) => Buffer): void {
  assertNoSymlinkComponent(path)
  const fd = openSync(path, access | constants.O_CREAT | constants.O_APPEND | noFollowFlag, mode)
  try {
    writeAllSync(fd, bytesFor(fd))
    fsyncFd(fd)
  } catch (error) {
    rethrowAsFsError(error)
  } finally {
    closeSync(fd)
  }
}

/** Remove a file or a symlink. The final entry is not followed. Ancestors that are symlinks are refused. */
export function removePathSync(path: string): void {
  assertNoSymlinkComponent(dirname(path))
  try {
    unlinkSync(path)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/** Remove a directory tree. A symlink at `path` is not followed: callers unlink links with `removePathSync`. */
export function removeTreeSync(path: string): void {
  assertNoSymlinkComponent(dirname(path))
  try {
    rmSync(path, { recursive: true, force: true })
  } catch (error) {
    rethrowAsFsError(error)
  }
}

function missingPath(error: unknown): boolean {
  return (error instanceof FsError && error.kind === 'notFound') || errnoCode(error) === 'ENOENT'
}

/** Remove a file or a symlink. A missing name is success. A directory is refused. Ancestors that are symlinks are refused. */
export function removePathIfPresentSync(path: string): void {
  try {
    removePathSync(path)
  } catch (error) {
    if (missingPath(error)) return
    throw error
  }
}

/** `removePathIfPresentSync` without blocking the caller. */
export async function removePathIfPresent(path: string): Promise<void> {
  assertNoSymlinkComponent(dirname(path))
  try {
    await unlink(path)
  } catch (error) {
    if (missingPath(error)) return
    rethrowAsFsError(error)
  }
}

/** `removeTreeSync` without blocking the caller. A missing name is success. */
export async function removeTree(path: string): Promise<void> {
  assertNoSymlinkComponent(dirname(path))
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/** Copy one file. `flags` is Node's copyFile flags (exclusive, clone). A symlink is refused. */
export function copyPathSync(from: string, to: string, flags?: number): void {
  assertNoSymlinkComponent(from)
  assertNoSymlinkComponent(dirname(to))
  try {
    copyFileSync(from, to, flags)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/** Set permission bits. A symlink is refused, so the mode cannot land on its target. */
export function setPathModeSync(path: string, mode: number): void {
  assertNoSymlinkComponent(path)
  try {
    chmodSync(path, mode)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/** `setPathModeSync` without blocking the caller. */
export async function setPathMode(path: string, mode: number): Promise<void> {
  assertNoSymlinkComponent(path)
  try {
    await chmod(path, mode)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

async function closeHandleQuietly(handle: FileHandle): Promise<void> {
  try {
    await handle.close()
  } catch {
    // best-effort: the handle is already closed, and the caller is cleaning up after another error
  }
}

/** A write that publishes by rename: the destination keeps its old bytes until `commit`. */
export type AtomicWriteHandle = {
  handle: FileHandle
  /** Append all of `bytes` to the temp file. */
  write(bytes: Uint8Array | string): Promise<void>
  /** Sync the temp file, close it and rename it over the destination. */
  commit(): Promise<void>
  /** Close and delete the temp file; the destination is untouched. Safe after `commit`. */
  abort(): Promise<void>
}

/**
 * Open a temp file next to `path` for a streamed write. Nothing is published until
 * `commit`, so a crash or an `abort` leaves the old file whole. Mode defaults to
 * owner-only. A symlink is refused.
 */
export async function openAtomicWriteHandle(path: string, mode = 0o600): Promise<AtomicWriteHandle> {
  const options: WriteFileAtomicOptions = { mode }
  let temp: string | undefined
  let handle: FileHandle | undefined
  try {
    const prepared = prepare(path, options)
    temp = tempPath(prepared.destination, undefined)
    assertNoSymlinkComponent(temp)
    handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag, prepared.fileMode)
    const opened = handle
    const tempFile = temp
    let finished = false
    return {
      handle: opened,
      write: (bytes) => opened.writeFile(bytes),
      commit: async () => {
        try {
          await opened.sync()
          await opened.close()
          finished = true
          publishTemp(tempFile, prepared, Buffer.alloc(0), options)
        } catch (error) {
          finished = true
          await closeHandleQuietly(opened)
          rmSync(tempFile, { force: true })
          rethrowAsFsError(error)
        }
      },
      abort: async () => {
        if (finished) return
        finished = true
        await closeHandleQuietly(opened)
        rmSync(tempFile, { force: true })
      },
    }
  } catch (error) {
    if (handle) await closeHandleQuietly(handle)
    if (temp !== undefined) rmSync(temp, { force: true })
    rethrowAsFsError(error)
  }
}

/**
 * Remove `path` when it holds only empty folders. A file or a symlink anywhere keeps it and
 * the folders above that entry; nothing is followed. True when `path` is gone.
 */
export function removeEmptyDirectoriesSync(path: string): boolean {
  assertNoSymlinkComponent(path)
  return removeFolderOfEmptyFolders(path)
}

/** `removeEmptyDirectoriesSync` below its checked root: a directory entry is never a symlink. */
function removeFolderOfEmptyFolders(path: string): boolean {
  let entries: { name: string; isDirectory: () => boolean }[]
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return true
    if (errnoCode(error) === 'ENOTDIR') return false
    rethrowAsFsError(error)
  }
  let empty = true
  for (const entry of entries) {
    if (!entry.isDirectory() || !removeFolderOfEmptyFolders(join(path, entry.name))) empty = false
  }
  if (!empty) return false
  try {
    rmdirSync(path)
  } catch (error) {
    if (errnoCode(error) === 'ENOTEMPTY' || errnoCode(error) === 'EEXIST') return false
    rethrowAsFsError(error)
  }
  return true
}

/** A vault folder that is not there (moved, renamed, deleted, or a disk not mounted). Nothing re-creates it (SE2). */
export function vaultFolderMissingError(root: string): Error {
  return new Error(`Vault folder not found at ${root}.`)
}

/** True when `root` is not an existing directory. Only the new-vault create path (electron/vaultCreate.ts) makes one. */
export function vaultFolderMissing(root: string): boolean {
  return vaultFolderAvailability(root) === 'missing'
}

/**
 * Whether the vault folder at `root` can be opened (SE3): `missing` when it is not an existing
 * directory, `permission` when Poutine may not read and write it, `io` for any other failure.
 */
export function vaultFolderAvailability(root: string): 'ok' | 'missing' | 'permission' | 'io' {
  try {
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return 'missing'
    accessSync(root, constants.R_OK | constants.W_OK | constants.X_OK)
    return 'ok'
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    return code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io'
  }
}

/**
 * Creates `relativeDir` inside the vault at `root` one folder at a time, never `root` itself:
 * a vault folder that is gone fails with `vaultFolderMissingError` instead of coming back as an
 * empty vault (SE2). Returns the absolute directory.
 */
export function ensureDirectoryInsideVault(root: string, relativeDir: string): string {
  if (vaultFolderMissing(root)) throw vaultFolderMissingError(root)
  const target = resolve(root, relativeDir)
  if (!pathIsInsideRoot(root, target)) throw new UntrustedPathError('Refusing to create a folder outside the vault.')
  let current = resolve(root)
  for (const segment of relative(current, target).split(sep).filter(Boolean)) {
    current = join(current, segment)
    try {
      mkdirSync(current)
    } catch (error) {
      if (errnoCode(error) === 'EEXIST') continue
      // The vault folder went away while its subfolders were being made.
      // Windows reports a file in the way as ENOENT, not ENOTDIR (the vault itself is still there).
      if (errnoCode(error) === 'ENOENT') {
        if (vaultFolderMissing(root)) throw vaultFolderMissingError(root)
        throw errno('ENOTDIR', errorMessage(error))
      }
      rethrowAsFsError(error)
    }
  }
  return target
}

/**
 * A folder, with its parents, that only this user can open, outside any vault: an encrypted
 * backup's plaintext lives in one (SY9). Returns the absolute directory.
 */
export function ensurePrivateDirectory(path: string): string {
  const target = resolve(path)
  try {
    mkdirSync(target, { recursive: true, mode: 0o700 })
  } catch (error) {
    rethrowAsFsError(error)
  }
  return target
}

/** Create `path` and no parents. An existing name throws `EEXIST` (an install lock). */
export function claimDirectorySync(path: string): void {
  try {
    mkdirSync(path)
  } catch (error) {
    rethrowAsFsError(error)
  }
}

/** `ensureDirectoryInsideVault` for the folder that holds the vault-relative file `relativePath`. */
export function ensureParentInsideVault(root: string, relativePath: string): string {
  return ensureDirectoryInsideVault(root, dirname(relativePath))
}

/**
 * Whether files in `directory` keep their executable bit, probed as `git init` probes
 * `core.filemode`: exFAT and SMB volumes report every file as executable (WN5).
 */
export function directoryKeepsFileModes(directory: string): boolean {
  const probe = join(directory, atomicTempName())
  createExclusiveSync(probe, '', 0o644)
  try {
    const before = statSync(probe).mode
    chmodSync(probe, before ^ 0o100)
    return (statSync(probe).mode & 0o100) !== (before & 0o100)
  } finally {
    rmSync(probe, { force: true })
  }
}

/** Hard-links `from` at `to` (`EEXIST` when `to` exists); false when the volume has no hard links. */
function linkedNoReplace(from: string, to: string): boolean {
  try {
    hardLink(from, to)
    return true
  } catch (error) {
    if (volumeHasNoHardLinks(error)) return false
    throw error
  }
}

/** A move that linked `to` but could not unlink `from`: both paths now name the file. */
export class MoveUnfinishedError extends FsError {
  constructor(code: string, message: string) {
    super(fsKind(code), code, message)
    this.name = 'MoveUnfinishedError'
  }
}

/**
 * Move `from` onto `to` only when `to` is absent. A file is `link` then `unlink`
 * (the link fails with `EEXIST` instead of replacing). A directory, or a file on a
 * volume without hard links (exFAT, SMB; WN4), is renamed only after `to` is
 * confirmed missing.
 */
export function movePathNoReplaceSync(from: string, to: string): void {
  assertNoSymlinkComponent(dirname(from))
  assertNoSymlinkComponent(dirname(to))
  let info: { isDirectory: () => boolean }
  try {
    info = lstatSync(from)
  } catch (error) {
    rethrowAsFsError(error)
  }
  try {
    if (!info.isDirectory() && linkedNoReplace(from, to)) {
      try {
        unlinkSync(from)
      } catch (error) {
        throw new MoveUnfinishedError(errnoCode(error) ?? 'EIO', errorMessage(error))
      }
      return
    }
    // A directory, or a volume without hard links (WN4): a rename after the existence check.
    assertPathAbsent(to)
    retrySharingViolationSync(() => renameSync(from, to))
  } catch (error) {
    if (error instanceof FsError) throw error
    rethrowAsFsError(error)
  }
}

/** The names of the regular files directly in `directory` (a symlink is not one), listed once per copy. */
async function regularFilesIn(directory: string, listed: Map<string, Set<string>>): Promise<Set<string>> {
  const known = listed.get(directory)
  if (known) return known
  // best-effort: a directory listing used only to count copy progress
  const names = new Set((await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map((entry) => entry.name))
  listed.set(directory, names)
  return names
}

/**
 * Copy `source` into a new directory `destination`. `destination` must not
 * already exist, and it must not be `source` or anything inside it. The
 * filter sees a relative posix path; the source root itself is always copied.
 * Symlinks are copied as symlinks and every mtime is kept. Files are cloned
 * where the volume can (APFS `COPYFILE_FICLONE`), else copied. `onProgress`
 * hears the files and bytes taken so far; an aborted `signal` stops the copy.
 * A failure or a cancel removes the new directory.
 */
export type TreeCopyProgress = { files: number; bytes: number }
export type TreeCopyOptions = { signal?: AbortSignal; onProgress?: (progress: TreeCopyProgress) => void }

export async function copyFilteredTree(
  source: string,
  destination: string,
  copied: (relativePosix: string) => boolean,
  options: TreeCopyOptions = {},
): Promise<void> {
  const progress: TreeCopyProgress = { files: 0, bytes: 0 }
  const listed = new Map<string, Set<string>>()
  const from = resolve(source)
  const to = resolve(destination)
  if (to === from || pathIsInsideRoot(from, to)) {
    throw new FsError('io', 'EINVAL', 'Refusing to copy a folder into itself.')
  }
  try {
    mkdirSync(to)
  } catch (error) {
    rethrowAsFsError(error)
  }
  try {
    await cp(from, to, {
      recursive: true,
      verbatimSymlinks: true,
      // A backup keeps every file's mtime (SY12): git's index stat cache stays valid in the copy.
      preserveTimestamps: true,
      // PF14: an APFS clone where the volume supports it; anywhere else a plain copy.
      mode: constants.COPYFILE_FICLONE,
      filter: async (src: string) => {
        options.signal?.throwIfAborted()
        const rel = relative(from, src)
        if (!rel) return true
        const portable = rel.split(sep).join('/')
        if (portable === '..' || portable.startsWith('../') || isAbsolute(rel)) return false
        if (!copied(portable)) return false
        if (options.onProgress) {
          // A progress count only: a directory entry that is a regular file (a symlink is not one, so it counts nothing).
          const siblings = await regularFilesIn(dirname(src), listed)
          // best-effort: a file size used only to count copy progress
          const entry = siblings.has(basename(src)) ? await stat(src).catch(() => null) : null
          if (entry) {
            progress.files += 1
            progress.bytes += entry.size
            options.onProgress({ ...progress })
          }
        }
        return true
      },
    })
  } catch (error) {
    try {
      removeTreeSync(to)
    } catch (removeError) {
      const copyMessage = errorMessage(error)
      const removeMessage = errorMessage(removeError)
      throw new FsError('io', errnoCode(error) ?? 'EIO', `${copyMessage} (the partial folder could not be removed: ${removeMessage})`)
    }
    rethrowAsFsError(error)
  }
}
