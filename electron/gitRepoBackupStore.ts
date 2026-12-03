import { randomUUID } from 'node:crypto'
import { existsSync, type WriteStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { assertNoSymlinkComponent, createExclusiveSync, ensureDirectoryInsideVault, ensureParentInsideVault, ensurePrivateDirectory, movePathNoReplaceSync, openExclusiveOwnerWriteStream, removeEmptyDirectoriesSync, removePathIfPresent, removeTree, renamePath, setPathMode, writeFileAtomic } from './atomicWrite'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { gitRepoArchiveExtractName, isEncryptedGitRepoArchiveName, isGitRepoArchiveName, isGitRepoUnpackedBackupName, nextFreeGitRepoBackupStem } from '../src/domain/backupNames'
import { parseConflictInbox } from '../src/domain/conflictInboxFile'
import syncSidecars from '../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }
import { executableAssetPaths } from './assetExecuteBits'
import { restoreContract } from '../src/domain/restoreContract.generated'
import { backupTreeRefusalMessage, restorableTreeRefusal } from '../src/domain/restorableTree'
import { readSetting } from '../src/domain/settings/readSetting'
import { localDateKey, nowMs } from '../src/domain/dateKeys'
import { osTime, osTimeIso } from '../src/domain/gitAndOsTime'
import { errorMessage, errnoCode } from '../src/domain/errors'
import { countLabelWithZero } from '../src/domain/listCounts'
import { requireVaultFlush } from '../src/domain/vaultFlush'
import { readArchivePrefix } from './backupFileIo'
import { decryptGcmBackup, encryptGcmBackup, isGcmBackupPrefix } from './backupGcm'
import { defaultCommandTimeoutMs, type CommandResult, type RunCommandOptions } from './commandRunner'
import { sanitizeUntrustedGitDir } from './gitCommand'
import { poutineElectronLogger } from './logger'
import { gitRepoTar, gitRepoTarEntriesRefusal, type GitRepoTar } from './gitRepoTar'
import { isVaultGitExcludedPath } from './vaultGitExclusions'
import { gitRepoArchiveFormatRefusal, gitRepoArchiveSidecarPath, gitRepoRefsState, readGitRepoArchiveSidecar, verifyArchiveIntegrity, verifyExtractedGitHistory, writeGitRepoArchiveSidecar } from './gitRepoArchiveIntegrity'
import { currentVaultFormat } from '../src/domain/vaultFormat'
import type { IpcEventBroadcast } from './ipcEvents'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { uniqueSorted } from '../src/domain/uniqueSorted'
import { trimTrailingUrlSlash } from '../src/domain/baseUrl'

type GitRepoBackupProgress = (message: string) => void
/** How a restore moves HEAD to `target` in one step, and back. */
type RestorePlan = { target: string; previousHead: string | null; apply: () => Promise<void>; undo: () => Promise<void> }
/** A settled restore: at its commit or back at the vault's; files moved into `folder` because they were in the way, and files that stay there. */
/** `movedFirst`: the leftovers the restore moved before it began, which stay in `folder` once it settled forward. */
type SettledRestore = { restored: boolean; folder?: string; setAside: string[]; stranded: string[]; movedFirst: string[] }

/** The files a settled restore left in its leftovers folder (iOS `SettledRestore.inFolder`): none, undefined. */
function leftoversInFolder(settled: SettledRestore): RestoreLeftovers | undefined {
  const count = settled.restored ? settled.movedFirst.length + settled.setAside.length : settled.stranded.length
  return settled.folder && count > 0 ? { folder: settled.folder, count } : undefined
}
/** A fresh restore's trailer naming the roots it replaced, as Swift's `FreshRestoreHistory.commitMessage` writes it. */
export function freshRestoreTrailer(roots: readonly string[]) {
  return `${restoreContract.freshCommitTrailer}: ${uniqueSorted(roots).join(' ')}`
}
/** `git rev-list --max-parents=0 HEAD`'s roots; none when HEAD has no commit. */
function rootCommitLines(result: CommandResult) {
  return result.code === 0 ? markdownTextLines(result.stdout).map((line) => line.trim()).filter(Boolean) : []
}
/** SY3: where a restore moved the files the backup does not hold, and how many. */
export type RestoreLeftovers = { folder: string; count: number }

export type ElectronGitRepoBackupStoreDeps = {
  assertTrustedVaultRoot(root: string): Promise<string>
  /** Creates or repairs the vault's git repo; the caller holds the repo write lock. */
  ensureWorkspaceGitRepoLocked(root: string): Promise<void>
  /** The cross-process repo write lock the sync helper also takes (SYNC-3); main passes `withRecoveredRepoWriteLock`. */
  withRepoWriteLock<T>(root: string, fn: () => Promise<T>): Promise<T>
  flushAllWorkspaceGitCommits: () => Promise<{ ok: boolean }>
  flushAllRendererUnsavedData: (reason: string) => Promise<{ ok: boolean }>
  readAppSettings(): Promise<Record<string, unknown>>
  currentVaultPathFromSettings(settings: Record<string, unknown>): string
  runCommand(command: string, args: string[], options?: RunCommandOptions & { input?: Buffer }): Promise<CommandResult>
  runGit(root: string, args: string[]): Promise<CommandResult>
  compactLocalTimestamp(date?: Date): string
  broadcastToWindows: IpcEventBroadcast
  hasPendingLanSyncCommands(): boolean
  beginVaultRestore(root: string): void
  endVaultRestore(root: string): void
  /** Runs a restore as the exclusive `restore` job of the vault's write queue (STORE-9, R7): the pending writes are committed first, and every later write waits for it. */
  runExclusiveRestore<T>(root: string, run: () => Promise<T>): Promise<T>
  documentsPath(): string
  showItemInFolder(path: string): void
  /** This build's version, written into each archive's sidecar (SY13). */
  appVersion(): string
  /** SY9: where an encrypted backup's plaintext lives, never the backup folder (often iCloud Drive). Defaults to the user's temporary folder. */
  backupPlaintextDirectory?(): string
  /** R13: the in-process tar; tests pass a stand-in. Defaults to node-tar. */
  tar?: GitRepoTar
}

export function createElectronGitRepoBackupStore(deps: ElectronGitRepoBackupStoreDeps) {
  const runGit = (root: string, args: string[]) => deps.runGit(root, args)
  const tar = deps.tar ?? gitRepoTar
  /** `git -C <dir> <args>`, with `dir` allowed by its exact path like runGit's root (a vault in a folder another account owns). */
  const gitIn = (dir: string, args: string[], signal?: AbortSignal, input?: Buffer) => deps.runCommand('git', ['-C', dir, ...args], { signal, gitRoot: dir, ...(input ? { input } : {}) })
  let activeOperationController: AbortController | null = null
  /**
   * SY9: an encrypted backup's plaintext (its decrypted tgz and its unpack) lives in a folder of
   * its own under the plaintext directory, never in the backup folder. By unpack path: the
   * unpack's backup folder and the password it was unpacked with (process memory only, so the
   * safety copy can be encrypted; never written to disk). Also every plaintext folder an
   * operation is using.
   */
  const encryptedUnpacks = new Map<string, { backupFolder: string; password: string }>()
  const livePlaintextFolders = new Set<string>()
  const plaintextDirectory = () => resolve(deps.backupPlaintextDirectory?.() ?? join(tmpdir(), 'poutine-backup-plaintext'))

  function newPlaintextFolder() {
    const folder = join(plaintextDirectory(), randomUUID())
    livePlaintextFolders.add(folder)
    return ensurePrivateDirectory(folder)
  }

  async function removePlaintextFolder(folder: string) {
    // best-effort: a plaintext unpack is removed once its password is gone
    await removeBackupItemPath(folder, { recursive: true }).catch(() => undefined)
    livePlaintextFolders.delete(folder)
  }

  /** This process's encrypted unpacks of `archiveDirectory` that are still there. */
  function encryptedUnpacksOf(archiveDirectory: string) {
    return [...encryptedUnpacks].filter(([path, unpack]) => unpack.backupFolder === archiveDirectory && existsSync(join(path, '.git'))).map(([path]) => path)
  }

  /** SY9: an encrypted unpack is removed with its plaintext folder, and its password forgotten. */
  async function dropEncryptedUnpack(extractPath: string) {
    if (!encryptedUnpacks.delete(extractPath)) return false
    await removePlaintextFolder(dirname(extractPath))
    return true
  }

  /** SY9 launch recovery: plaintext an earlier run left (killed mid-unpack, or unpacked and never restored) is removed; its password went with that run. */
  async function removeEarlierRunsPlaintext() {
    const root = plaintextDirectory()
    // best-effort: plaintext left by an earlier run is removed only when its directory can be listed
    const entries = await readdir(root).catch(() => [] as string[])
    for (const name of entries) {
      const folder = join(root, name)
      // best-effort: plaintext an earlier run left is removed on the next launch
      if (!livePlaintextFolders.has(folder)) await removeBackupItemPath(folder, { recursive: true }).catch(() => undefined)
    }
  }

  async function createVaultGitRepoArchive(root: string, options: { password?: string } = {}) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const controller = beginCancellableOperation()
    try {
      await requireFlush('backup-vault-git-repo')
      return await deps.withRepoWriteLock(trustedRoot, () => createVaultGitRepoArchiveInternal(trustedRoot, {
        signal: controller.signal,
        password: options.password,
        progress: (message) => deps.broadcastToWindows('backupProgress', { message }),
      }))
    } finally {
      endCancellableOperation(controller)
    }
  }

  /** Archives the vault's `.git`. The caller flushed pending commits and holds the repo write lock (SYNC-3). */
  async function createVaultGitRepoArchiveInternal(trustedRoot: string, options: { signal?: AbortSignal; progress?: GitRepoBackupProgress; password?: string } = {}) {
    throwIfCancelled(options.signal)
    options.progress?.('Staging vault files…')
    await deps.ensureWorkspaceGitRepoLocked(trustedRoot)
    const gitDir = join(trustedRoot, '.git')
    const gitStats = await stat(gitDir).catch((error: unknown) => {
      poutineElectronLogger.exception('backup.git_dir_unreadable', error)
      return null
    })
    if (!gitStats?.isDirectory()) throw new Error('Vault does not have a .git directory to archive.')
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    await mkdir(archiveDirectory, { recursive: true })
    const vaultName = basename(trustedRoot)
    const password = options.password?.length ? options.password : undefined
    const archivePath = nextAvailableGitRepoArchivePath(archiveDirectory, vaultName, password ? restoreContract.encryptedArchiveSuffix : restoreContract.plainArchiveSuffix)
    const plaintextFolder = password ? newPlaintextFolder() : ''
    const tarPath = password ? join(plaintextFolder, 'backup.tgz') : archivePath
    options.progress?.('Reading .git files…')
    options.progress?.('Compressing archive…')
    // SEC-R5: set once this attempt claimed the archive name exclusively. A name another writer
    // took between choosing and claiming fails the claim, and the cleanup leaves that file alone.
    let archiveCreated = false
    let tarOutput: WriteStream | undefined
    try {
      // SY7: plain ustar with no extended attributes, ACLs, file flags or AppleDouble data, so
      // the one Swift tar reader (GitBackupTar) unpacks a Mac archive on iOS.
      const refs = await gitRepoRefsState(runGit, trustedRoot)
      // A backup restore would refuse is not made: the live HEAD tree passes the same rule as a restore (an unborn HEAD has no tree).
      if (refs.headCommit) await assertRestorableTree(join(trustedRoot, '.git'), options.signal ?? new AbortController().signal)
      // An encrypted archive is claimed empty here and filled by the rename of the encrypted file.
      if (password) createExclusiveSync(archivePath)
      else tarOutput = openExclusiveOwnerWriteStream(archivePath)
      archiveCreated = true
      tarOutput ??= openExclusiveOwnerWriteStream(tarPath)
      await tar.create(trustedRoot, tarOutput, options.signal ?? undefined).catch((error: unknown) => {
        throwIfCancelled(options.signal)
        throw new Error(`Unable to create vault git repo archive: ${errorMessage(error)}`)
      })
      throwIfCancelled(options.signal)
      // The archive passes the entry rule a restore applies (a symbolic link, a name Windows reserves, ...), so none is kept that restore would refuse.
      const entriesRefusal = gitRepoTarEntriesRefusal(await tar.list(tarPath, options.signal ?? undefined))
      if (entriesRefusal) throw new Error(`This vault can't be backed up: ${entriesRefusal}`)
      if (password) {
        options.progress?.('Encrypting archive…')
        throwIfCancelled(options.signal)
        await encryptGcmBackup(tarPath, archivePath, password)
        throwIfCancelled(options.signal)
      }
      await writeGitRepoArchiveSidecar(archivePath, { appVersion: deps.appVersion(), vaultFormat: currentVaultFormat, ...refs })
    } catch (error) {
      tarOutput?.destroy()
      if (archiveCreated) {
        // best-effort: a partial archive is removed after the backup failure the caller receives
        await removePathIfPresent(archivePath).catch(() => undefined)
        // best-effort: a partial sidecar is removed after the backup failure the caller receives
        await removeBackupItemPath(gitRepoArchiveSidecarPath(archivePath), { recursive: false }).catch(() => undefined)
      }
      throw error
    } finally {
      if (plaintextFolder) await removePlaintextFolder(plaintextFolder)
    }
    options.progress?.('Writing backup file…')
    return archivePath
  }

  async function gitRepoArchiveDirectory(root: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    return customBackupFolderPathFromSettings(await deps.readAppSettings()) || dirname(trustedRoot)
  }

  async function currentBackupFolderInfo() {
    const settings = await deps.readAppSettings()
    const customPath = customBackupFolderPathFromSettings(settings)
    if (customPath) return { path: customPath, type: 'custom' as const }
    const root = deps.currentVaultPathFromSettings(settings)
    if (root) return { path: dirname(root), type: 'default' as const }
    return { path: deps.documentsPath(), type: 'default' as const }
  }

  async function listVaultGitRepoArchives(root: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const parent = await gitRepoArchiveDirectory(trustedRoot)
    await mkdir(parent, { recursive: true })
    const entries = await readdir(parent, { withFileTypes: true })
    const archives: Array<{ path: string; name: string; updatedAt: string; size: number; encrypted?: boolean }> = []
    const extracts: Array<{ path: string; name: string; updatedAt: string; size: number; files: Array<{ path: string; updatedAt: string; size: number }> }> = []
    for (const entry of entries) {
      const fullPath = join(parent, entry.name)
      const archiveName = entry.isFile() && isGitRepoArchiveName(entry.name)
      const unpackedName = entry.isDirectory() && isGitRepoUnpackedBackupName(entry.name)
      // The default folder is the vault's parent (Documents). Names that are not backups,
      // including Windows shell junctions, are skipped. A link is not followed (PORT-1).
      if (!archiveName && !unpackedName) continue
      const entryStat = await entryNoFollowSkipLink(fullPath)
      if (!entryStat) continue
      if (archiveName && entryStat.isFile()) {
        archives.push({ path: fullPath, name: entry.name, updatedAt: osTimeIso(osTime(entryStat.mtime)), size: entryStat.size, encrypted: isEncryptedGitRepoArchiveName(entry.name) || undefined })
      } else if (unpackedName && entryStat.isDirectory()) {
        // An unpacked backup in the folder is untrusted until its .git is sanitized (SEC-6).
        try {
          await sanitizeUntrustedGitDir(join(fullPath, '.git'))
        } catch (error) {
          poutineElectronLogger.exception('backup.unpacked_sanitize_failed', error)
          continue
        }
        extracts.push({
          path: fullPath,
          name: entry.name,
          updatedAt: osTimeIso(osTime(entryStat.mtime)),
          size: 0,
          files: await listGitRepoExtractFiles(fullPath),
        })
      }
    }
    // SY9: this folder's encrypted unpacks, which live in the plaintext directory.
    for (const unpack of encryptedUnpacksOf(parent)) {
      const unpackStat = await stat(unpack).catch(backupAbsent('backup.unpack_unreadable', null))
      if (!unpackStat) continue
      extracts.push({ path: unpack, name: basename(unpack), updatedAt: osTimeIso(osTime(unpackStat.mtime)), size: 0, files: await listGitRepoExtractFiles(unpack) })
    }
    archives.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    extracts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { archives, extracts }
  }

  async function gitRepoBackupStatus(root: string, options: { sinceHours?: number } = {}) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    await requireFlush('backup-status')
    const gitDir = join(trustedRoot, '.git')
    const gitStats = await stat(gitDir).catch(backupAbsent('backup.status_git_dir_unreadable', null))
    if (!gitStats?.isDirectory()) return { needsBackup: false, archiveCount: 0 }
    const sinceHours = Number.isFinite(options.sinceHours) && options.sinceHours && options.sinceHours > 0 ? options.sinceHours : 24
    const result = await gitIn(trustedRoot, ['log', '-1', '--format=%H%x00%cI'])
    if (result.code !== 0 || !result.stdout.trim()) return { needsBackup: false, archiveCount: 0 }
    const [latestCommit = '', latestCommitAt = ''] = result.stdout.trim().split('\u0000')
    const latestCommitTime = Date.parse(latestCommitAt)
    if (!latestCommit || !Number.isFinite(latestCommitTime)) return { needsBackup: false, archiveCount: 0 }
    const archives = (await listVaultGitRepoArchives(trustedRoot)).archives
    const latestArchiveAt = archives[0]?.updatedAt
    const latestArchiveTime = latestArchiveAt ? Date.parse(latestArchiveAt) : 0
    const cutoffTime = nowMs() - sinceHours * 60 * 60 * 1000
    return {
      needsBackup: latestCommitTime >= cutoffTime && latestArchiveTime < latestCommitTime,
      latestCommit,
      latestCommitAt,
      latestArchiveAt,
      archiveCount: archives.length,
    }
  }

  async function extractVaultGitRepoArchive(root: string, archivePath: string, options: { password?: string } = {}) {
    const controller = beginCancellableOperation()
    let decryptedTgzPath = ''
    let extractPath = ''
    let plaintextFolder = ''
    let unpacked = false
    let encrypted = false
    try {
      const { parent, archivePath: resolvedArchive, archiveName } = await assertSiblingGitRepoArchive(root, archivePath)
      const progress = (message: string) => deps.broadcastToWindows('extractProgress', { message })
      throwIfCancelled(controller.signal)
      // SY13: a backup of another vault format (or one with no marker) is refused before anything is unpacked.
      const refusal = gitRepoArchiveFormatRefusal(await readGitRepoArchiveSidecar(resolvedArchive))
      if (refusal) throw new Error(refusal)
      let tgzPath = resolvedArchive
      let archivePassword = ''
      if (isEncryptedGitRepoArchiveName(archiveName)) {
        const password = options.password ?? ''
        if (!password) throw new Error('This backup is password-protected. Enter its password to unpack it.')
        encrypted = true
        archivePassword = password
        progress('Decrypting archive…')
        // An earlier unpack of this backup is replaced.
        const extractName = gitRepoArchiveExtractName(archiveName)
        for (const earlier of encryptedUnpacksOf(parent).filter((unpack) => basename(unpack) === extractName)) await dropEncryptedUnpack(earlier)
        plaintextFolder = newPlaintextFolder()
        decryptedTgzPath = join(plaintextFolder, 'backup.tgz')
        const prefix = await readArchivePrefix(resolvedArchive)
        throwIfCancelled(controller.signal)
        if (isGcmBackupPrefix(prefix)) await decryptGcmBackup(resolvedArchive, decryptedTgzPath, password)
        else throw new Error(wrongPasswordMessage)
        throwIfCancelled(controller.signal)
        tgzPath = decryptedTgzPath
      }
      progress('Reading archive…')
      // SY8: the gzip CRC and length are checked before tar reads anything.
      await verifyArchiveIntegrity(tgzPath, controller.signal)
      const tarEntries = await tar.list(tgzPath, controller.signal).catch((error: unknown) => {
        throwIfCancelled(controller.signal)
        // A password-protected archive that does not unpack is a wrong password or a damaged file.
        if (tgzPath === decryptedTgzPath) throw new Error(wrongPasswordMessage)
        throw new Error(`Unable to inspect git repo archive: ${errorMessage(error)}`)
      })
      throwIfCancelled(controller.signal)
      progress('Decompressing…')
      const entriesRefusal = gitRepoTarEntriesRefusal(tarEntries)
      if (entriesRefusal) throw new Error(entriesRefusal)
      const entryCount = tarEntries.length
      const extractName = gitRepoArchiveExtractName(archiveName)
      extractPath = join(plaintextFolder || parent, extractName)
      poutineElectronLogger.debug('backup_restore.extract_started', { archivePath: resolvedArchive, extractPath, entryCount })
      await removeBackupItemPath(extractPath, { recursive: true })
      await mkdir(extractPath, { recursive: true })
      progress(`Unpacking files (0 of ${entryCount})...`)
      const startedAt = nowMs()
      await tar.extract(tgzPath, extractPath, controller.signal).catch(async (error: unknown) => {
        throwIfCancelled(controller.signal)
        // A failed unpack is not kept.
        await removeBackupItemPath(extractPath, { recursive: true })
        throw new Error(`Unable to unpack git repo archive: ${errorMessage(error)}`)
      })
      poutineElectronLogger.debug('backup_restore.tar_extract_finished', { archivePath: resolvedArchive, extractPath, entryCount, elapsedMs: nowMs() - startedAt })
      throwIfCancelled(controller.signal)
      progress(`Unpacking files (${entryCount} of ${entryCount})...`)
      // Nothing opens or runs git on the unpack between the extract and the sanitize below: the entry list was
      // refused up front (gitRepoTarEntriesRefusal) if it held a symbolic link, so the unpack holds only files and
      // folders and the chmod walk below can follow no link out of it.
      await chmodTreeWritableSearchable(extractPath)
      // The archive's .git is untrusted: no git runs against it before its config, hooks and attributes are replaced (SEC-6).
      await sanitizeUntrustedGitDir(join(extractPath, '.git'))
      if (encrypted) encryptedUnpacks.set(extractPath, { backupFolder: parent, password: archivePassword })
      await assertSiblingGitRepoExtract(root, extractPath)
      // SY8: every object of the extracted history is checked before the extract counts as verified.
      progress('Checking history…')
      await verifyExtractedGitHistory(runGit, extractPath)
      poutineElectronLogger.info('backup_restore.extract_verified', { archivePath: resolvedArchive, extractPath, entryCount, elapsedMs: nowMs() - startedAt })
      unpacked = true
      return extractPath
    } finally {
      // best-effort: a decrypted temp archive is removed after the unpack
      if (decryptedTgzPath) await removePathIfPresent(decryptedTgzPath).catch(() => undefined)
      // A failed or cancelled unpack of an encrypted archive must not leave the decrypted tree behind.
      // A plain archive's unpack stays: a refused symlink inside .git is still there to inspect.
      if (plaintextFolder && !unpacked) {
        encryptedUnpacks.delete(extractPath)
        await removePlaintextFolder(plaintextFolder)
      }
      endCancellableOperation(controller)
    }
  }

  function restoreVaultGitRepoArchiveExtractFresh(root: string, extractPath: string, options: { password?: string } = {}) {
    return runRestore(root, extractPath, 'restore-vault-git-repo-fresh', options, restoreFreshExclusive)
  }

  function restoreVaultGitRepoArchiveExtract(root: string, extractPath: string, options: { password?: string } = {}) {
    return runRestore(root, extractPath, 'restore-vault-git-repo', options, restoreInPlaceExclusive)
  }

  /** Both restores: a listed sibling extract, no sync in flight, a saved vault, one cancellable exclusive run. */
  async function runRestore<T>(
    root: string,
    extractPath: string,
    flushReason: string,
    options: { password?: string },
    exclusive: (trustedRoot: string, gitDir: string, signal: AbortSignal, enteredPassword?: string) => Promise<T>,
  ) {
    const { trustedRoot, gitDir } = await assertSiblingGitRepoExtract(root, extractPath)

    if (deps.hasPendingLanSyncCommands()) {
      throw new Error('A sync is in progress. Please wait for sync to finish before restoring.')
    }

    await requireFlush(flushReason)
    const controller = beginCancellableOperation()
    try {
      return await deps.runExclusiveRestore(trustedRoot, () => exclusive(trustedRoot, gitDir, controller.signal, options.password))
    } finally {
      endCancellableOperation(controller)
    }
  }

  async function restoreFreshExclusive(trustedRoot: string, gitDir: string, signal: AbortSignal, enteredPassword?: string) {
    // Inside the vault and device-local, as on iOS: a restore writes nothing beside the vault,
    // whose parent may not be writable.
    const staging = join(trustedRoot, ...restoreContract.freshStagingPath.split('/'))
    return restoreExclusive(trustedRoot, gitDir, signal, enteredPassword, {
      swap: async () => {
        deps.broadcastToWindows('restoreProgress', { message: 'Preparing fresh working tree…' })
        ensureDirectoryInsideVault(trustedRoot, dirname(restoreContract.freshStagingPath))
        await materializeGitHeadSnapshot(gitDir, staging, (command, args, options) => deps.runCommand(command, args, options), signal)
        deps.broadcastToWindows('restoreProgress', { message: 'Creating fresh git repo…' })
        // SY6 (option A): the vault keeps its id, and the new history names the roots of the
        // histories it replaces (the live vault's and the backup's). A peer still on the old
        // history refuses to merge it and asks its user which to keep (UnrelatedHistoryRule in
        // PoutineGitCore); the two are never merged silently.
        const replacedRoots = [
          ...rootCommitLines(await gitIn(trustedRoot, ['rev-list', '--max-parents=0', 'HEAD'], signal)),
          ...rootCommitLines(await deps.runCommand('git', ['--git-dir', gitDir, 'rev-list', '--max-parents=0', 'HEAD'], { signal })),
        ]
        throwIfCancelled(signal)
        await runGitCommandOrThrow(staging, ['init', '--initial-branch=main'], 'Unable to initialize fresh git repo.', signal)
        await runGitCommandOrThrow(staging, ['add', '-A'], 'Unable to stage fresh restored files.', signal)
        await runGitCommandOrThrow(staging, [
          '-c', 'user.name=Poutine', '-c', 'user.email=poutine@local', 'commit', '--allow-empty',
          '-m', restoreContract.freshCommitSubject, '-m', freshRestoreTrailer(replacedRoots),
        ], 'Unable to create fresh restore commit.', signal)
        // The new repo's .git replaces the vault's, as iOS's InPlaceGitRestore swaps it; device
        // files never left the vault, so they stay untracked in the restored repo.
        const target = (await runGitCommandOrThrow(staging, ['rev-parse', '--verify', 'HEAD^{commit}'], 'Unable to read the fresh restore commit.', signal)).stdout.trim()
        return restoreInVault(trustedRoot, signal, {
          target,
          previousHead: await headCommit(trustedRoot),
          apply: () => swapInGitDir(trustedRoot, join(staging, '.git')),
          undo: () => swapBackGitDir(trustedRoot),
        })
      },
      // Staging is inside the vault. Removing it after the lock drops lets a waiter
      // that started at vault:replaced take the repo during that delete (SYNC-3).
      cleanup: async () => {
        // best-effort: restore staging is removed after the restore result is already in hand
        await removeBackupItemPath(staging, { recursive: true }).catch(() => undefined)
      },
    })
  }

  /** A failed, timed-out, or missing flush means the archive would miss unsaved work. Nothing is written. */
  function requireFlush(reason: string) {
    return requireVaultFlush(deps.flushAllRendererUnsavedData, deps.flushAllWorkspaceGitCommits, reason)
  }

  async function restoreInPlaceExclusive(trustedRoot: string, gitDir: string, signal: AbortSignal, enteredPassword?: string) {
    return restoreExclusive(trustedRoot, gitDir, signal, enteredPassword, {
      swap: async () => {
        // SY6: a restore is a FORWARD commit. The vault's own history goes on: the backup's
        // HEAD tree is committed as "Restore vault to <backup date>" with the current HEAD as
        // its parent, so peers receive it as an ordinary change (their mass-deletion hold still
        // asks once per peer) and the next sync never fast-forwards it away. The backup's .git
        // is only an object source. The commit is made in the vault's own repo, and the
        // checkout below moves HEAD to it only after the leftovers are out of its way.
        deps.broadcastToWindows('restoreProgress', { message: 'Preparing restore commit…' })
        const { commit, parent } = await commitRestoreForward(trustedRoot, gitDir, signal)

        // The branch moves in one step (to the commit only from the HEAD it was made on); the
        // checkout is the settle step's, so a stop between the two is one launch recovery finishes.
        return restoreInVault(trustedRoot, signal, {
          target: commit,
          previousHead: parent,
          apply: async () => {
            deps.broadcastToWindows('restoreProgress', { message: 'Restoring files…' })
            await runGitCommandOrThrow(trustedRoot, ['update-ref', '-m', 'restore from backup', 'HEAD', commit, parent ?? ''], 'Unable to move the vault to the restore commit.')
          },
          undo: async () => {
            await runGitCommandOrThrow(trustedRoot, parent ? ['update-ref', 'HEAD', parent, commit] : ['update-ref', '-d', 'HEAD', commit], 'Unable to move the vault back to its own commit.')
          },
        })
      },
    })
  }

  /**
   * The shell both restores share: the vault is marked as restoring and the whole restore holds the
   * repo write lock, so the sync helper never commits or merges into the repo while it is backed
   * up, rebuilt and swapped in (SYNC-3). `swap` makes the safety backup's restore (fresh repo or
   * forward commit) and returns the leftovers; `cleanup` runs before the plaintext unpack is
   * dropped, still inside the lock.
   */
  async function restoreExclusive(
    trustedRoot: string,
    gitDir: string,
    signal: AbortSignal,
    enteredPassword: string | undefined,
    plan: { swap: () => Promise<RestoreLeftovers | undefined>; cleanup?: () => Promise<void> },
  ) {
    deps.beginVaultRestore(trustedRoot)
    const extractPath = dirname(gitDir)
    try {
      return await deps.withRepoWriteLock(trustedRoot, async () => {
        try {
          throwIfCancelled(signal)
          await assertRestorableTree(gitDir, signal)
          const backupPath = await safetyBackup(trustedRoot, extractPath, signal, enteredPassword)
          const leftovers = await plan.swap()
          deps.broadcastToWindows('vault:replaced', { root: trustedRoot, reason: restoreContract.replacementEventReason, backupPath })
          const restoredCommit = await latestCommitInfo(trustedRoot)
          return { backupPath, restoredCommit, leftovers }
        } finally {
          await plan.cleanup?.()
          // The plaintext unpack is removed before the lock drops (SYNC-3).
          await dropEncryptedUnpack(extractPath)
        }
      })
    } finally {
      await dropEncryptedUnpack(extractPath)
      deps.endVaultRestore(trustedRoot)
    }
  }

  /**
   * Both restores, in the vault itself (nothing is written beside it): device-local state stays
   * where it is (SY2); every other file the live index does not track moves to a dated folder
   * in the contract's `leftoversFolder` (SY3), so the checkout can't write over one at a path the
   * backup holds. The `.git.restore-checkout` marker, written first, names the restore's commit,
   * the vault's commit before it and the files moved aside. Then `apply` moves HEAD to the
   * restore's commit in one step (the ref in place, the `.git` swap fresh), and
   * `finishRestoreCheckout` checks it out. A failure in this session undoes `apply` and checks
   * the vault's own commit back out, so a failed restore leaves the vault as it was (the
   * leftovers go back), or, when the undo did not take, fully restored; never a mixed tree. When
   * neither can finish, the marker stays: no commit is made until launch recovery finishes it,
   * and the leftovers stay aside so it overwrites none.
   */
  async function restoreInVault(trustedRoot: string, signal: AbortSignal, plan: RestorePlan): Promise<RestoreLeftovers | undefined> {
    const leftovers = await listRestoreLeftovers(trustedRoot, signal)
    throwIfCancelled(signal)
    deps.broadcastToWindows('restoreProgress', { message: 'Replacing vault files…' })
    const folder = leftovers.length > 0 ? nextLeftoversFolder(trustedRoot) : null
    const { marker } = gitDirSwapPaths(trustedRoot)
    await writeRestoreMarker(trustedRoot, { target: plan.target, previousHead: plan.previousHead, leftovers: folder ? { folder: slashPath(relative(trustedRoot, folder)), paths: leftovers } : null })
    try {
      if (folder) moveRestoreLeftovers(trustedRoot, folder, leftovers)
    } catch (error) {
      // best-effort: the restore marker is removed after the move failure the caller receives
      await removeBackupItemPath(marker, { recursive: false }).catch(() => undefined)
      throw error
    }
    let settled: SettledRestore
    try {
      await plan.apply()
      settled = await finishRestoreCheckout(trustedRoot)
    } catch (error) {
      // N6: a failed undo is never dropped; it is logged with where the vault ended up, and the
      // error names it when the vault cannot settle either.
      let undoError: unknown = null
      try {
        await plan.undo()
      } catch (failure) {
        undoError = failure
      }
      try {
        settled = await finishRestoreCheckout(trustedRoot)
      } catch (settleError) {
        if (undoError !== null) logRestoreUndoFailure(undoError, 'unsettled')
        throw unsettledRestoreError(error, [undoError, settleError], folder)
      }
      if (undoError !== null) logRestoreUndoFailure(undoError, settled.restored ? 'restored' : 'as-before')
      if (!settled.restored) throw failureWithStranded(error, settled)
    }
    if (settled.restored) await dropAssetExecuteBits(trustedRoot)
    await flagConflictInboxBeforeRestore(trustedRoot)
    return leftoversInFolder(settled)
  }

  /**
   * Settles the restore the marker names, in the direction HEAD shows: at the restore's commit it
   * checks that out (forward), anywhere else the vault's commit before it (back). Every file at a
   * path either commit holds that has neither commit's bytes (a file someone put there since,
   * or a folder or link in the way) first moves to the leftovers folder, so no checkout
   * overwrites it. Then HEAD is checked out unless the worktree already matches it, and the
   * files only the other commit holds are removed (they are in the safety backup, or are the
   * restore's own). Going back puts the moved-aside leftovers back. The marker and the other
   * `.git` go last; a failure keeps them, so the next launch settles it again.
   */
  async function finishRestoreCheckout(root: string): Promise<SettledRestore> {
    const head = await headCommit(root)
    // A marker that can't be read names no commits: HEAD is checked out, still moving what is in the way aside.
    const marker = await readRestoreMarker(root) ?? { target: head ?? '', previousHead: null, leftovers: null }
    const restored = head === marker.target
    const headBlobs = await treeBlobs(root, restored ? marker.target : marker.previousHead)
    const otherBlobs = await treeBlobs(root, restored ? marker.previousHead : marker.target)
    const leftoversFolder = marker.leftovers ? join(root, ...marker.leftovers.folder.split('/')) : null
    const { onDisk, foreign } = await worktreeAgainst(root, headBlobs, otherBlobs)
    let folder = leftoversFolder
    if (foreign.length > 0) {
      folder ??= nextLeftoversFolder(root)
      moveRestoreLeftovers(root, folder, foreign)
      for (const path of foreign) onDisk.delete(path)
    }
    const otherOnly = [...otherBlobs.keys()].filter((path) => !headBlobs.has(path))
    const matchesHead = [...headBlobs].every(([path, blob]) => onDisk.get(path) === blob) && otherOnly.every((path) => !onDisk.has(path))
    if (!matchesHead && headBlobs.size > 0) {
      await runGitCommandOrThrow(root, ['reset', '-q', '--hard', 'HEAD'], 'Unable to restore working tree from backup.')
    }
    for (const path of otherOnly) {
      if (onDisk.has(path)) await removeVaultRelativeNoFollow(root, path)
    }
    const stranded = !restored && leftoversFolder && marker.leftovers ? putRestoreLeftoversBack(root, { folder: leftoversFolder, paths: marker.leftovers.paths }) : []
    const swap = gitDirSwapPaths(root)
    // best-effort: the restore marker is removed once the settle has finished
    await removeBackupItemPath(swap.marker, { recursive: false }).catch(() => undefined)
    // best-effort: swap folders are removed once the settle has finished
    for (const gitDir of [swap.old, swap.staging]) await removeBackupItemPath(gitDir, { recursive: true }).catch(() => undefined)
    return {
      restored,
      folder: folder ?? undefined,
      setAside: foreign,
      stranded: [...stranded, ...(restored ? [] : foreign)],
      movedFirst: leftoversFolder && marker.leftovers ? marker.leftovers.paths : [],
    }
  }

  /** The restored files under an `assets` folder lose their execute bit (SEC-2, SEC-3); the next save commits the mode. */
  async function dropAssetExecuteBits(root: string) {
    const listed = await gitIn(root, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'])
    if (listed.code !== 0) throw new Error('Unable to list the restored files.')
    for (const path of executableAssetPaths(listed.stdout)) await setPathMode(join(root, ...path.split('/')), 0o644)
  }

  async function headCommit(root: string) {
    const result = await gitIn(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
    return result.code === 0 ? result.stdout.trim() : null
  }

  /** `rev`'s files and blob ids, from whichever of the vault's `.git` folders holds it; none when no folder does (nothing is then taken as its bytes). */
  async function treeBlobs(root: string, rev: string | null) {
    const blobs = new Map<string, string>()
    if (!rev) return blobs
    const { destination, old, staging } = gitDirSwapPaths(root)
    for (const gitDir of [destination, old, staging]) {
      if (!existsSync(gitDir)) continue
      const listed = await gitIn(root, ['--git-dir', gitDir, 'ls-tree', '-r', '-z', '--full-tree', rev])
      if (listed.code !== 0) continue
      for (const entry of listed.stdout.split('\0')) {
        const tab = entry.indexOf('\t')
        const [, type, blob] = entry.slice(0, tab).split(' ')
        if (tab > 0 && type === 'blob' && blob) blobs.set(entry.slice(tab + 1), blob)
      }
      return blobs
    }
    return blobs
  }

  /**
   * The blob id of each file at a path of either tree, and the paths whose content is neither
   * tree's: a file with other bytes, a folder or link where a file goes, or a file or link in
   * place of a folder one of them holds.
   */
  async function worktreeAgainst(root: string, headBlobs: Map<string, string>, otherBlobs: Map<string, string>) {
    const onDisk = new Map<string, string>()
    const foreign = new Set<string>()
    const files: string[] = []
    const checkedParents = new Set<string>()
    const paths = new Set([...headBlobs.keys(), ...otherBlobs.keys()])
    for (const path of paths) {
      const parts = path.split('/')
      let blocked = false
      for (let depth = 1; depth < parts.length && !blocked; depth += 1) {
        const parent = parts.slice(0, depth).join('/')
        if (foreign.has(parent)) blocked = true
        else if (!checkedParents.has(parent)) {
          checkedParents.add(parent)
          const info = await entryNoFollow(join(root, ...parent.split('/')))
          if (info && !info.isDirectory()) { foreign.add(parent); blocked = true }
        }
      }
      if (blocked) continue
      const info = await entryNoFollow(join(root, ...parts))
      if (!info) continue
      if (info.isFile()) files.push(path)
      else foreign.add(path)
    }
    for (const [path, id] of await hashWorktreeFiles(root, files)) {
      if (id && (id === headBlobs.get(path) || id === otherBlobs.get(path))) onDisk.set(path, id)
      else foreign.add(path)
    }
    return { onDisk, foreign: [...foreign] }
  }

  /**
   * SY6: in `repo` (the live vault's repo), makes the commit of the backup's HEAD tree on top of
   * the current HEAD, and returns it without moving HEAD: "Restore vault to <backup date>" with a `Poutine-Restore:` trailer naming
   * the backup commit, and the HEAD it goes on top of (null when the vault has no commit). The backup's objects are fetched into `repo` (its .git is sanitized,
   * SEC-6); a vault with no commit yet gets the restore as its first commit.
   */
  async function commitRestoreForward(repo: string, backupGitDir: string, signal: AbortSignal) {
    const sourceRef = 'refs/poutine/restore-source'
    await runGitCommandOrThrow(repo, ['fetch', '--no-tags', '--no-write-fetch-head', '--quiet', backupGitDir, `+HEAD:${sourceRef}`], 'Unable to read the backup history.', signal)
    const backupHead = (await runGitCommandOrThrow(repo, ['rev-parse', '--verify', `${sourceRef}^{commit}`], 'Unable to read the backup commit.', signal)).stdout.trim()
    const backupDate = (await runGitCommandOrThrow(repo, ['log', '-1', '--format=%cI', backupHead], 'Unable to read the backup date.', signal)).stdout.trim()
    const liveHead = await gitIn(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], signal)
    const parent = liveHead.code === 0 ? ['-p', liveHead.stdout.trim()] : []
    const day = backupDate ? localDateKey(new Date(backupDate)) : 'its backup'
    const commit = (await runGitCommandOrThrow(repo, [
      '-c', 'user.name=Poutine', '-c', 'user.email=poutine@local',
      'commit-tree', `${backupHead}^{tree}`, ...parent, '-m', `${restoreContract.inPlaceCommitSubjectPrefix}${day}`, '-m', `${restoreContract.inPlaceCommitTrailer}: ${backupHead}`,
    ], 'Unable to create the restore commit.', signal)).stdout.trim()
    await runGitCommandOrThrow(repo, ['update-ref', '-d', sourceRef], 'Unable to clean up after the restore.', signal)
    return { commit, parent: liveHead.code === 0 ? liveHead.stdout.trim() : null }
  }

  /**
   * Refuses a backup whose HEAD tree breaks the one tree rule (`restorableTreeRefusal`, shared
   * with Swift's backup restore and LAN import): a symbolic link, a submodule, another mode, a path
   * nested too deeply or too many entries. Checking such a tree out would let a later save write
   * outside the vault (SEC-1, SEC-6). Runs before anything is replaced, so a refused restore
   * changes nothing.
   */
  async function assertRestorableTree(gitDir: string, signal: AbortSignal) {
    const result = await deps.runCommand('git', ['--git-dir', gitDir, 'ls-tree', '-r', '-t', '-z', '--full-tree', 'HEAD'], { signal, timeoutMs: defaultCommandTimeoutMs })
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'Unable to read the backup tree.')
    const entries = result.stdout.split('\0').filter((line) => line.length > 0).map((line) => ({ mode: line.slice(0, line.indexOf(' ')), path: line.slice(line.indexOf('\t') + 1) }))
    const refusal = restorableTreeRefusal(entries)
    if (refusal) throw new Error(backupTreeRefusalMessage(refusal))
  }

  /** Settles a restore a kill interrupted; what it left in its leftovers folder is for the vault-open notice. */
  async function recoverInterruptedRestore(root: string): Promise<RestoreLeftovers | undefined> {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    await removeEarlierRunsPlaintext()
    // Under the repo write lock: never while a restore (which holds it) is mid-swap, nor beside a sync (SYNC-3).
    return deps.withRepoWriteLock(trustedRoot, async () => {
      // A fresh restore stopped before its swap leaves only its staging: the vault is untouched.
      // best-effort: fresh restore staging is removed before recovery
      await removeBackupItemPath(join(trustedRoot, ...restoreContract.freshStagingPath.split('/')), { recursive: true }).catch(() => undefined)
      if (!(await recoverInterruptedGitDirSwap(trustedRoot))) return undefined
      const settled = await finishRestoreCheckout(trustedRoot)
      poutineElectronLogger.info('backup_restore.recovered', { restored: settled.restored, setAside: settled.setAside.length, stranded: settled.stranded.length })
      return leftoversInFolder(settled)
    })
  }

  function cancelBackupOperation() {
    activeOperationController?.abort()
    activeOperationController = null
    return Promise.resolve({ ok: true as const })
  }

  async function deleteVaultGitRepoItem(root: string, itemPath: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    const resolved = resolve(itemPath)
    if (encryptedUnpacks.get(resolved)?.backupFolder === archiveDirectory) {
      await dropEncryptedUnpack(resolved)
      return
    }
    const itemName = basename(resolved)
    const isArchive = isGitRepoArchiveName(itemName)
    const isExtract = isGitRepoUnpackedBackupName(itemName)
    if (dirname(resolved) !== archiveDirectory || (!isArchive && !isExtract)) {
      throw new Error('Selected item is not a valid git repo archive or unpacked backup in this backup directory.')
    }
    if (isArchive) {
      await removeBackupItemPath(resolved, { recursive: false })
      await removeBackupItemPath(gitRepoArchiveSidecarPath(resolved), { recursive: false })
    } else {
      await removeBackupItemPath(resolved, { recursive: true })
    }
  }

  async function openVaultGitRepoArchive(root: string, archivePath: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    const resolved = resolve(archivePath)
    const itemName = basename(resolved)
    if (dirname(resolved) !== archiveDirectory || !isGitRepoArchiveName(itemName)) {
      throw new Error('Selected item is not a valid git repo archive next to this vault.')
    }
    deps.showItemInFolder(resolved)
  }

  async function assertSiblingGitRepoArchive(root: string, archivePath: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    const resolved = resolve(archivePath)
    const archiveName = basename(resolved)
    if (dirname(resolved) !== archiveDirectory || !isGitRepoArchiveName(archiveName)) {
      throw new Error('Selected archive is not a valid git repo archive in the backup directory.')
    }
    return { trustedRoot, parent: archiveDirectory, archivePath: resolved, archiveName }
  }

  async function assertSiblingGitRepoExtract(root: string, extractPath: string) {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    const resolved = resolve(extractPath)
    const extractName = basename(resolved)
    // In the backup folder, or one of its encrypted unpacks in the plaintext directory (SY9).
    const inPlace = dirname(resolved) === archiveDirectory || encryptedUnpacks.get(resolved)?.backupFolder === archiveDirectory
    if (!inPlace || !isGitRepoUnpackedBackupName(extractName)) {
      throw new Error('Selected unpacked backup is not valid for this backup directory.')
    }
    const gitDir = join(resolved, '.git')
    const gitStats = await stat(gitDir).catch((error: unknown) => {
      poutineElectronLogger.exception('backup.unpacked_git_dir_unreadable', error)
      return null
    })
    if (!gitStats?.isDirectory()) throw new Error('Selected unpacked backup does not contain a .git directory.')
    // Re-sanitize: the unpacked folder may have changed since it was extracted (SEC-6).
    await sanitizeUntrustedGitDir(gitDir)
    return { trustedRoot, parent: archiveDirectory, extractPath: resolved, extractName, gitDir }
  }

  async function listGitRepoExtractFiles(extractPath: string) {
    const gitDir = join(extractPath, '.git')
    const result = await deps.runCommand('git', ['--git-dir', gitDir, 'ls-tree', '-r', 'HEAD', '--name-only'], {
      signal: AbortSignal.timeout(defaultCommandTimeoutMs),
      timeoutMs: defaultCommandTimeoutMs,
    })
    if (result.code !== 0) return []
    return result.stdout.split(/\r?\n/u).filter(Boolean).map((path) => ({ path, updatedAt: '', size: 0 }))
  }

  /** A stem no backup name of any kind holds (the restore contract's rule, as on iOS), plus `suffix`. */
  function nextAvailableGitRepoArchivePath(parent: string, vaultName: string, suffix: string) {
    const base = `${gitRepoArchivePrefix(vaultName)}${deps.compactLocalTimestamp()}`
    return join(parent, `${nextFreeGitRepoBackupStem(base, (name) => existsSync(join(parent, name)))}${suffix}`)
  }

  return {
    createVaultGitRepoArchive,
    gitRepoArchiveDirectory,
    currentBackupFolderInfo,
    listVaultGitRepoArchives,
    gitRepoBackupStatus,
    extractVaultGitRepoArchive,
    restoreVaultGitRepoArchiveExtract,
    restoreVaultGitRepoArchiveExtractFresh,
    recoverInterruptedRestore,
    cancelBackupOperation,
    deleteVaultGitRepoItem,
    openVaultGitRepoArchive,
    isGitRepoUnpackedBackupName,
  }

  function beginCancellableOperation() {
    activeOperationController?.abort()
    const controller = new AbortController()
    activeOperationController = controller
    return controller
  }

  function endCancellableOperation(controller: AbortController) {
    if (activeOperationController === controller) activeOperationController = null
  }

  /**
   * PF4: the blob id of each worktree file, paths over stdin (`hash-object --stdin-paths`), never
   * in argv. stdin carries one path per line, drops a trailing CR and C-unquotes a line that
   * starts with `"`, so a path with a newline or CR, or one that starts with `"`, is hashed
   * alone (`hash-object -- <path>`).
   */
  async function hashWorktreeFiles(root: string, files: string[]): Promise<Map<string, string>> {
    const ids = new Map<string, string>()
    const alone = (path: string) => /[\n\r]/u.test(path) || path.startsWith('"')
    const listed = files.filter((path) => !alone(path))
    if (listed.length > 0) {
      const hashed = await runGitCommandOrThrow(root, ['hash-object', '--stdin-paths'], 'Unable to read the vault\'s files.', undefined, Buffer.from(`${listed.join('\n')}\n`))
      const lines = markdownTextLines(hashed.stdout)
      listed.forEach((path, index) => ids.set(path, lines[index]?.trim() ?? ''))
    }
    for (const path of files.filter(alone)) {
      ids.set(path, (await runGitCommandOrThrow(root, ['hash-object', '--', path], 'Unable to read the vault\'s files.')).stdout.trim())
    }
    return ids
  }

  async function runGitCommandOrThrow(root: string, args: string[], fallbackMessage: string, signal?: AbortSignal, input?: Buffer) {
    const result = await gitIn(root, args, signal, input)
    throwIfCancelled(signal)
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || fallbackMessage)
    return result
  }

  /**
   * SY9: the safety copy of the live vault. It is encrypted when the backup being restored is,
   * or when the latest backup is, with the password the backup was unpacked with (or the one
   * entered for the restore); never a new plain archive then. Plain only when neither is, and
   * then the latest backup is reused when it already matches the live .git.
   */
  async function safetyBackup(trustedRoot: string, extractPath: string, signal: AbortSignal, enteredPassword?: string) {
    const unpackPassword = encryptedUnpacks.get(extractPath)?.password
    const latestArchive = await latestGitRepoArchive(trustedRoot)
    const latestEncrypted = Boolean(latestArchive && isEncryptedGitRepoArchiveName(latestArchive))
    const password = unpackPassword ?? (latestEncrypted ? enteredPassword || undefined : undefined)
    if (latestEncrypted && !password) throw new Error(latestBackupEncryptedMessage)
    const progress = (message: string) => deps.broadcastToWindows('restoreProgress', { message })
    const reused = !password && latestArchive ? await latestMatchingGitRepoArchive(trustedRoot, latestArchive) : undefined
    if (reused) return reused
    progress('Creating safety backup…')
    return createVaultGitRepoArchiveInternal(trustedRoot, { password, progress, signal })
  }

  async function gitListedOthers(root: string, ignored: boolean, signal: AbortSignal) {
    const result = await gitIn(root, ['ls-files', '-z', '-o', '--exclude-standard', ...ignored ? ['-i'] : []], signal)
    throwIfCancelled(signal)
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'Unable to list files kept across a restore.')
    return result.stdout.split('\0').filter(Boolean)
  }

  /**
   * The live vault's files its index does not track that a restore moves aside (SY3): untracked
   * and ignored files, as git lists them (this does not walk the vault), hidden files and files
   * that arrived outside the write queue included. Device-local state, every path the shared list
   * `shared/vault-git-exclusions.json` excludes (the writer lock and the leftovers folder among
   * them), stays where it is (SY2); the derived index is rebuilt.
   */
  async function listRestoreLeftovers(liveRoot: string, signal: AbortSignal) {
    const listed = [...await gitListedOthers(liveRoot, false, signal), ...await gitListedOthers(liveRoot, true, signal)]
    const leftovers = new Set<string>()
    for (const rel of listed) {
      const portable = trimTrailingUrlSlash(slashPath(rel))
      if (isRestoreSurvivor(portable) && !isVaultGitExcludedPath(portable)) leftovers.add(portable)
    }
    return [...leftovers]
  }

  async function latestCommitInfo(root: string) {
    const logResult = await deps.runGit(root, ['log', '-1', '--format=%H\t%h\t%aI\t%s'])
    if (logResult.code !== 0) return undefined
    const line = logResult.stdout.trim()
    const tabIdx1 = line.indexOf('\t')
    const tabIdx2 = line.indexOf('\t', tabIdx1 + 1)
    const tabIdx3 = line.indexOf('\t', tabIdx2 + 1)
    if (tabIdx1 <= 0 || tabIdx2 <= tabIdx1 || tabIdx3 <= tabIdx2) return undefined
    return {
      hash: line.slice(0, tabIdx1),
      shortHash: line.slice(tabIdx1 + 1, tabIdx2),
      committedAt: line.slice(tabIdx2 + 1, tabIdx3),
      subject: line.slice(tabIdx3 + 1),
    }
  }

  async function latestMatchingGitRepoArchive(trustedRoot: string, latestArchive: string) {
    deps.broadcastToWindows('restoreProgress', { message: 'Checking existing backup…' })
    // SY13/SY14: the sidecar's refs digest says whether the archive already holds this history.
    const sidecar = await readGitRepoArchiveSidecar(latestArchive)
    const current = await gitRepoRefsState(runGit, trustedRoot).catch((error: unknown) => {
      poutineElectronLogger.exception('backup.refs_unreadable', error)
      return null
    })
    return sidecar && current && !gitRepoArchiveFormatRefusal(sidecar) && sidecar.refsDigest === current.refsDigest ? latestArchive : undefined
  }

  /** The newest backup of this vault, plain or encrypted. */
  async function latestGitRepoArchive(trustedRoot: string) {
    const archiveDirectory = await gitRepoArchiveDirectory(trustedRoot)
    const prefix = gitRepoArchivePrefix(basename(trustedRoot))
    const entries = await readdir(archiveDirectory, { withFileTypes: true }).catch(backupAbsent('backup.archive_dir_unreadable', []))
    let latest: { path: string; mtimeMs: number } | undefined
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith(prefix) || !isGitRepoArchiveName(entry.name)) continue
      const fullPath = join(archiveDirectory, entry.name)
      const entryStat = await stat(fullPath).catch(backupAbsent('backup.archive_unreadable', null))
      if (!entryStat) continue
      if (!latest || entryStat.mtimeMs > latest.mtimeMs) latest = { path: fullPath, mtimeMs: entryStat.mtimeMs }
    }
    return latest?.path
  }
}

const wrongPasswordMessage = 'Wrong password or damaged backup'
/** SY9: a restore of a plain backup while the latest backup is encrypted needs the backup password. */
export const latestBackupEncryptedMessage = 'Your latest backup is password-protected. Enter the backup password so the safety backup made before restoring is encrypted too.'

/** The restore IPC's options from the renderer: only a non-empty string password is kept. */
export function restorePasswordOption(options: unknown): { password?: string } {
  const password = options && typeof options === 'object' ? (options as { password?: unknown }).password : undefined
  return typeof password === 'string' && password.length > 0 ? { password } : {}
}

export { isEncryptedGitRepoArchiveName, isGitRepoArchiveName }

/** A backup, unpack or restore the user stopped (Cancel, or the Settings panel closing). */
class GitRepoBackupCancelledError extends Error {
  constructor() {
    super('cancelled')
    this.name = 'GitRepoBackupCancelledError'
  }
}

/** The IPC answer of a cancellable backup operation: a cancel is `cancelled`, every other failure rejects (R14). */
export async function answerBackupCancel<T>(run: () => Promise<T>): Promise<T | { ok: false; reason: 'cancelled' }> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof GitRepoBackupCancelledError) return { ok: false, reason: 'cancelled' }
    throw error
  }
}

function throwIfCancelled(signal: AbortSignal | null | undefined) {
  if (signal?.aborted) throw new GitRepoBackupCancelledError()
}

/** A missing path is the absent answer. Any other error is logged and still absent. */
function backupAbsent<T>(event: string, absent: T): (error: unknown) => T {
  return (error: unknown) => {
    if (errnoCode(error) !== 'ENOENT') poutineElectronLogger.exception(event, error)
    return absent
  }
}

/** The entry itself (a link is not followed); null when nothing is there. */
function entryNoFollow(path: string) {
  return lstat(path).catch(backupAbsent('backup.entry_unreadable', null))
}

/** The entry itself, or null when it is missing or a link. */
async function entryNoFollowSkipLink(path: string) {
  const info = await entryNoFollow(path)
  if (!info || info.isSymbolicLink()) return null
  return info
}

/** One object so a test can slow the vault-staging delete that must stay inside the repo write lock. */
export const backupTreeRemoval = {
  remove: (target: string, options: { recursive?: boolean; force?: boolean }) => options.recursive ? removeTree(target) : removePathIfPresent(target),
}

async function removeBackupItemPath(target: string, options: { recursive: boolean }) {
  try {
    await backupTreeRemoval.remove(target, { recursive: options.recursive, force: true })
  } catch (error) {
    if (!options.recursive) throw error
    await chmodTreeWritableSearchable(target)
    await backupTreeRemoval.remove(target, { recursive: true, force: true })
  }
}

async function materializeGitHeadSnapshot(
  gitDir: string,
  destination: string,
  runCommand: ElectronGitRepoBackupStoreDeps['runCommand'],
  signal?: AbortSignal,
) {
  // best-effort: a stale snapshot directory is removed before it is written again
  await removeBackupItemPath(destination, { recursive: true }).catch(() => undefined)
  await mkdir(destination, { recursive: true })
  const result = await runCommand('git', ['--git-dir', gitDir, '--work-tree', destination, 'checkout', '-f', 'HEAD', '--', '.'], { signal })
  throwIfCancelled(signal)
  if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'Unable to materialize backup working tree.')
  // best-effort: a snapshot checkout git directory is removed after the files are written
  await removeBackupItemPath(join(destination, '.git'), { recursive: true }).catch(() => undefined)
}

/** An untracked or ignored path a restore keeps (carried or moved aside): never git's own files or an escaping path. */
function isRestoreSurvivor(portable: string): boolean {
  if (!portable || portable === '.git' || portable.startsWith('.git/') || portable.startsWith('.git.restore')) return false
  if (portable.startsWith('/') || portable.split('/').includes('..')) return false
  return true
}

const conflictInboxRelativePath = syncSidecars.conflictInbox

/** SY2: mark every open conflict-inbox entry `beforeRestore`. An inbox that isn't a JSON list is left as it is (STORE-4). */
async function flagConflictInboxBeforeRestore(staging: string) {
  const inboxPath = join(staging, ...conflictInboxRelativePath.split('/'))
  const text = await readFile(inboxPath, 'utf8').catch(backupAbsent('backup.conflict_inbox_unreadable', null))
  if (text === null) return
  let entries: ReturnType<typeof parseConflictInbox>
  try { entries = parseConflictInbox(text) } catch (error) {
    poutineElectronLogger.exception('backup.conflict_inbox_unreadable', error)
    return
  }
  if (entries.length === 0) return
  const flagged = entries.map((entry) => ({ ...entry, beforeRestore: true }))
  await writeFileAtomic(inboxPath, `${JSON.stringify(flagged, null, 2)}\n`)
}

/**
 * SY3: a new folder "<localDateKey>" (" 2", " 3" when taken) in the contract's
 * `leftoversFolder`. Inside the vault and device-local, never beside the vault nor in the backup
 * folder (often iCloud Drive): a move into it is a rename on the same volume, and no file uploads
 * anywhere it was not.
 */
function nextLeftoversFolder(vaultRoot: string) {
  const base = join(vaultRoot, ...restoreContract.leftoversFolder.split('/'), localDateKey())
  let folder = base
  for (let n = 2; existsSync(folder); n += 1) folder = `${base} ${n}`
  return folder
}

/** SY3: move (never delete) each path into `folder`, keeping its relative path. A failed move puts the ones moved so far back. */
function moveRestoreLeftovers(vaultRoot: string, folder: string, paths: readonly string[]) {
  ensureDirectoryInsideVault(vaultRoot, relative(vaultRoot, folder))
  const moved: string[] = []
  try {
    for (const portable of paths) {
      ensureParentInsideVault(folder, portable)
      movePathNoReplaceSync(join(vaultRoot, ...portable.split('/')), join(folder, ...portable.split('/')))
      moved.push(portable)
    }
  } catch (error) {
    throwAfterPuttingLeftoversBack(vaultRoot, { folder, paths: moved }, error)
  }
}

/**
 * Undo `moveRestoreLeftovers` after a failed move or swap: every moved file goes back where it
 * was and the emptied leftovers folder is removed. A file that cannot go back (a new file took
 * its path) stays in that folder, and the error says so: none is left outside the vault silently.
 */
function throwAfterPuttingLeftoversBack(vaultRoot: string, leftovers: { folder: string; paths: string[] }, error: unknown): never {
  throw failureWithStranded(error, { folder: leftovers.folder, stranded: putRestoreLeftoversBack(vaultRoot, leftovers) })
}

/**
 * A restore that failed and could not be put back either: `why` holds the undo's failure (null
 * when the undo itself went through) and the settle's, each named once.
 */
function unsettledRestoreError(error: unknown, why: readonly unknown[], folder: string | null) {
  const failures = why.filter((failure) => failure !== null)
  const reasons = [...new Set(failures.map(errorMessage))].join('; ')
  const aside = folder ? ` The files it moved aside are in ${folder}.` : ''
  return new Error(`${errorMessage(error)} The vault could not be put back as it was either (${reasons}). Poutine finishes the restore the next time it opens this vault.${aside}`, { cause: failures[0] })
}

/** N6: a restore's undo failed; `settled` says where the vault ended up after it. */
function logRestoreUndoFailure(error: unknown, settled: 'restored' | 'as-before' | 'unsettled') {
  poutineElectronLogger.exception('backup_restore.undo_failed', error, { settled })
}

/** `error`, naming the files that stay in the leftovers folder when there are any. */
function failureWithStranded(error: unknown, settled: { folder?: string; stranded: readonly string[] }) {
  const { stranded } = settled
  if (stranded.length === 0) return error
  return new Error(`${errorMessage(error)} ${countLabelWithZero(stranded.length, 'file')} could not be put back and ${stranded.length === 1 ? 'is' : 'are'} in ${settled.folder}: ${stranded.join(', ')}.`, { cause: error })
}

/** Moves each leftover back; returns the paths that stay in the leftovers folder. */
function putRestoreLeftoversBack(vaultRoot: string, leftovers: { folder: string; paths: string[] }): string[] {
  const stranded: string[] = []
  for (const portable of leftovers.paths) {
    try {
      movePathNoReplaceSync(join(leftovers.folder, ...portable.split('/')), join(vaultRoot, ...portable.split('/')))
    } catch {
      stranded.push(portable)
    }
  }
  try { removeEmptyDirectoriesSync(leftovers.folder) } catch {
    // best-effort: a leftovers folder that cannot be removed holds no file
  }
  return stranded
}

/** The `.git` swap's names in the vault, as iOS's InPlaceGitRestore names them, and the checkout marker. */
function gitDirSwapPaths(vaultRoot: string) {
  return {
    destination: join(vaultRoot, '.git'),
    staging: join(vaultRoot, '.git.restore-new'),
    old: join(vaultRoot, '.git.restore-old'),
    marker: join(vaultRoot, '.git.restore-checkout'),
  }
}

/**
 * A fresh restore's swap: `sourceGitDir` (the new one-commit repo) moves in as the vault's
 * `.git`, the old one to `.git.restore-old` until the checkout has finished. Only folders inside
 * the vault are renamed. A failed swap is put back by the restore's undo (`swapBackGitDir`),
 * whose own failure is reported (N6), never here.
 */
async function swapInGitDir(vaultRoot: string, sourceGitDir: string) {
  const { destination, staging, old } = gitDirSwapPaths(vaultRoot)
  // best-effort: leftover swap staging is removed before the git directory is renamed
  await removeBackupItemPath(staging, { recursive: true }).catch(() => undefined)
  // best-effort: a leftover previous git directory is removed before the swap
  await removeBackupItemPath(old, { recursive: true }).catch(() => undefined)
  await renamePath(sourceGitDir, staging)
  await renamePath(destination, old)
  await renamePath(staging, destination)
}

/** Undoes `swapInGitDir`: the vault's own `.git` goes back, the restore's to `.git.restore-new` (the settle step reads its files, then removes it). */
async function swapBackGitDir(vaultRoot: string) {
  const { destination, staging, old } = gitDirSwapPaths(vaultRoot)
  if (!existsSync(old)) return
  if (existsSync(destination)) {
    // best-effort: swap staging is cleared before the vault git directory is put back
    await removeBackupItemPath(staging, { recursive: true }).catch(() => undefined)
    await renamePath(destination, staging)
  }
  await renamePath(old, destination)
}

/**
 * Finishes an interrupted `.git` swap: a vault left with no `.git` gets the one the swap was
 * moving in (or, before that was ready, its own back). True when a marker shows a restore to
 * settle; without one (the restore had settled and only its cleanup stopped) the swap's
 * folders are removed.
 */
async function recoverInterruptedGitDirSwap(vaultRoot: string): Promise<boolean> {
  const { destination, staging, old, marker } = gitDirSwapPaths(vaultRoot)
  const isDirectory = async (path: string) => {
    try {
      return (await stat(path)).isDirectory()
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return false
      poutineElectronLogger.exception('backup.swap_stat_failed', error)
      throw error
    }
  }
  if (!(await isDirectory(destination))) {
    if (await isDirectory(staging)) await renamePath(staging, destination)
    else if (await isDirectory(old)) await renamePath(old, destination)
  }
  if (existsSync(marker)) return isDirectory(destination)
  // best-effort: swap folders are removed once recovery has put the git directory back
  for (const gitDir of [staging, old]) await removeBackupItemPath(gitDir, { recursive: true }).catch(() => undefined)
  return false
}

type RestoreMarker = { target: string; previousHead: string | null; leftovers: { folder: string; paths: string[] } | null }

/** The `.git.restore-checkout` marker: the restore's commit, the vault's commit before it, and the leftovers folder (vault-relative) with the paths moved into it. */
async function writeRestoreMarker(vaultRoot: string, marker: RestoreMarker) {
  await writeFileAtomic(gitDirSwapPaths(vaultRoot).marker, `${JSON.stringify(marker)}\n`)
}

async function readRestoreMarker(vaultRoot: string): Promise<RestoreMarker | null> {
  const text = await readFile(gitDirSwapPaths(vaultRoot).marker, 'utf8').catch(backupAbsent('backup.restore_marker_unreadable', null))
  if (text === null) return null
  let value: unknown
  try { value = JSON.parse(text) } catch (error) {
    poutineElectronLogger.exception('backup.restore_marker_unreadable', error)
    return null
  }
  if (!value || typeof value !== 'object') return null
  const { target, previousHead, leftovers } = value as Record<string, unknown>
  if (typeof target !== 'string' || (previousHead !== null && typeof previousHead !== 'string')) return null
  const folder = leftovers && typeof leftovers === 'object' ? (leftovers as Record<string, unknown>).folder : undefined
  const paths = leftovers && typeof leftovers === 'object' ? (leftovers as Record<string, unknown>).paths : undefined
  const validLeftovers = typeof folder === 'string' && isRestoreSurvivor(folder) && Array.isArray(paths)
    ? { folder, paths: paths.filter((path): path is string => typeof path === 'string' && isRestoreSurvivor(path)) }
    : null
  return { target, previousHead: previousHead, leftovers: validLeftovers }
}

/** True while a restore's marker is in the vault: it has not settled, so nothing may commit the worktree. */
export function hasUnsettledRestore(vaultRoot: string) {
  return existsSync(gitDirSwapPaths(vaultRoot).marker)
}

/**
 * Whether the vault write queue may auto-commit `vaultRoot`: only a known vault this instance owns, never while a
 * restore runs or has not settled (the worktree may be between two commits until launch recovery settles it).
 */
export function vaultMayAutoCommit(vaultRoot: string, state: { knownVault: boolean, restoreRunning: boolean, ownsInstanceLock: boolean }) {
  return state.knownVault && !state.restoreRunning && !hasUnsettledRestore(vaultRoot) && state.ownsInstanceLock
}

/** Removes a vault-relative file unless the path escapes the vault, is git's, or runs through a symlink. */
async function removeVaultRelativeNoFollow(vaultRoot: string, portable: string) {
  if (!isRestoreSurvivor(portable)) return
  const target = join(vaultRoot, ...portable.split('/'))
  try {
    assertNoSymlinkComponent(dirname(target))
  } catch {
    // best-effort: a survivor path that leaves the vault through a symlink is not removed
    return
  }
  // A file that can't be removed fails the settle (its marker stays) instead of leaving a mixed tree.
  await removeBackupItemPath(target, { recursive: false })
}

export function customBackupFolderPathFromSettings(settings: Record<string, unknown>) {
  const path = readSetting(settings, 'customBackupFolderPath')
  return path ? resolve(path) : ''
}

function gitRepoArchivePrefix(vaultName: string) {
  return `${vaultName}-git-repo-`
}

async function chmodTreeWritableSearchable(target: string) {
  const targetStats = await entryNoFollowSkipLink(target)
  if (!targetStats) return
  if (targetStats.isDirectory()) {
    // best-effort: a mode tighten on a backup directory after the backup itself succeeded
    await setPathMode(target, 0o700).catch(() => undefined)
    // best-effort: a backup directory that cannot be listed keeps the mode already set
    const entries = await readdir(target, { withFileTypes: true }).catch(() => [])
    await Promise.all(entries.map((entry) => chmodTreeWritableSearchable(join(target, entry.name))))
    return
  }
  // best-effort: a mode tighten on a backup file after the backup itself succeeded
  await setPathMode(target, 0o600).catch(() => undefined)
}
