/**
 * vault:* IPC. main passes the trusted registrar and every local these handlers use.
 */
import { app, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SyncCommand, SyncCommandName, SyncEvent } from '../src/app/syncBridge'
import { localDateKey } from '../src/domain/dateKeys'
import { sameVaultRoot } from '../src/domain/vaultEventRouting'
import { isMissingFileError } from '../src/domain/errorText/errorCore'
import { osTime, osTimeIso } from '../src/domain/gitAndOsTime'
import { historyRestoreRefusal, restoreBlockingPaths } from '../src/domain/objectHistoryRestore'
import { taskEvalNavTabs } from '../src/domain/taskEvalNavTabs'
import type { NewVaultLocation } from '../src/domain/newVaultLocation'
import type { VaultWatchResult } from '../src/domain/vaultWatch'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import type { VaultWriteAttribution } from '../src/services/vaultWritePrecondition'
import { bufferFromBinaryPayload } from './binaryPayload'
import { runGit } from './commandRunner'
import type { RestoreLeftovers } from './gitRepoBackupStore'
import type { IndexServiceHost } from './indexServiceHost'
import { sendIpcEvent } from './ipcEvents'
import { restoreLeftoversNoticeEvent } from '../src/platform/noticeChannel'
import { grantedVaultRootForMount, knownVaultRefusalMessage, knownVaultRootForMount, readVaultSettingsYamlSync } from './knownVaultTrust'
import { poutineElectronLogger } from './logger'
import { appendRedactedLogEntries } from './persistedLog'
import { grantOpenDialogFile, type ReadOnlyImportRoots } from './readOnlyImportRoots'
import { freeSharedVaultTarget, sharedVaultFolderName } from './sharedVaultFolder'
import { vaultFolderAvailability } from './atomicWrite'
import type { CreateVaultRequest, CreateVaultResult } from './vaultCreate'
import { vaultChatFilesDirectory } from './vaultChatFiles'
import { removeStaleVaultTempFiles } from './vaultDurableWrite'
import { listVaultDirectory, walkVaultFileEntries } from './vaultFileWalk'
import { openVaultFormat, stampVaultFormatMarker } from './vaultFormatOpen'
import type { VaultMountRegistry } from './vaultMountRegistry'
import { pathExistsNoFollow, readFileNoFollow, readFileTailNoFollow, regularFileExistsNoFollow } from './vaultPathTrust'
import type { VaultRootTrust } from './vaultRootTrust'
import { isRuntimeDebugLogPath, rotateRuntimeDebugLog } from './vaultLogRetention'
import {
  vaultBatchOpsFromIpc,
  vaultTextWriteConditionFromIpc,
  vaultWriteAttributionFromIpc,
  type VaultFileOp,
  type VaultTextWriteCondition,
  type VaultWriteQueue,
} from './vaultWriteQueue'
import type { WindowVaultAccess } from './windowVaultAccess'
import {
  gitHistoryPageFromEntries,
  gitHistoryRelativePath,
  gitStderrFailure,
  keepChatsLocal,
  objectGitHistoryLogArgs,
  objectGitVersionAnswer,
  parseObjectGitHistory,
  type readObjectGitVersion,
  vaultGitHistoryLogArgs,
} from './workspaceGit'

type VaultIpcSender = { id: number; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void }
type VaultIpcEvent = { sender: VaultIpcSender }
type IpcLike = Pick<IpcRegistrar<VaultIpcEvent>, 'handle'>

type VaultWriteAnswer = { ok: true; revision: string } | { ok: false; reason: 'changed' | 'exists'; currentRevision: string | null }
type GitObjectVersion = Awaited<ReturnType<typeof readObjectGitVersion>>

export type VaultIpcDeps = {
  agentRunServices: { recoverAbandonedRuns: (root: string) => Promise<string[]> }
  assertSenderReadableFilePath: (senderId: number, path: unknown) => Promise<string>
  assertSenderVaultRoot: (senderId: number, root: unknown) => Promise<string>
  assertTrustedVaultRoot: (root: unknown) => Promise<string>
  claimVaultInstanceLock: (root: string, attempt?: number) => { ok: true } | { ok: false; ownerPid: number }
  confirmCloudVaultFolder: (folder: string | null | undefined) => Promise<boolean>
  ensureWorkspaceGitRepo: (root: string) => Promise<void>
  evalOpenDialogCopy: (kind?: 'test-gen' | 'pairs' | 'eval' | 'model-comparison') => { title: string; message: string; buttonLabel: string }
  flushWorkspaceGitCommit: (root: string) => Promise<{ ok: true; committed?: boolean; deferred?: boolean; keepPending?: string[] } | { ok: false; reason: string }>
  forgetVaultsTheDeviceNoLongerKnows: (roots: readonly string[], registryRoots: readonly string[]) => void
  gitDirtyWorkspacePaths: (root: string) => Promise<{ ok: true; dirtyPaths: string[] } | { ok: false; reason: 'no-repository' | 'status-failed' }>
  gitRepoBackupStore: { recoverInterruptedRestore: (root: string) => Promise<RestoreLeftovers | undefined> }
  grantVaultRoot: (root: string | null | undefined) => void
  importReadRoots: ReadOnlyImportRoots
  indexServiceHost: IndexServiceHost
  listJsonFiles: (directory: string) => Promise<{ path: string; updatedAt: string }[]>
  markOpenedVaultShared: (root: string) => Promise<void>
  openVaultInIndexService: (root: string) => void
  parseVaultGitHistory: (raw: string) => { revision: string; shortRevision: string; committedAt: string; author: string; subject: string; changedFiles: { status: string; path: string }[] }[]
  pruneVaultDayLogsDaily: (root: string) => Promise<void>
  queueDerivedStateOperation: <T>(root: string, operation: () => Promise<T>) => Promise<T>
  queueTrustedVaultTextWrite: (senderId: number, path: string, content: unknown, condition: VaultTextWriteCondition, attribution?: VaultWriteAttribution) => Promise<VaultWriteAnswer>
  readAppSettings: () => Promise<Record<string, unknown>>
  readGitObjectVersion: (root: string, path: string, revision: string) => Promise<GitObjectVersion>
  releaseVaultInstanceLock: (root: string) => void
  requestLanSyncResponse: <T>(command: SyncCommandName, match: (event: SyncEvent) => { value: T } | undefined, options: { timeoutMs: number; timeoutMessage: string; fields?: Partial<SyncCommand> }) => Promise<T>
  revokeIndexServiceVault: (webContentsId: number, root: string) => Promise<void>
  senderVaultFile: (senderId: number, path: unknown) => Promise<{ trustedPath: string; root: string }>
  showOpenDialogWithParent: (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>
  vaultCreator: { defaultNewVaultLocation: () => Promise<NewVaultLocation>; createVault: (request: CreateVaultRequest) => Promise<CreateVaultResult> }
  vaultEvalArtifactDirectory: (root: string, kind?: 'test-gen' | 'pairs' | 'eval' | 'model-comparison') => string
  vaultMounts: VaultMountRegistry
  vaultOpenBarrier: { begin: (root: string) => () => void }
  vaultQueuePath: (root: string, trustedPath: string) => string
  vaultRegistryPathsFromSettings: (settings: Record<string, unknown>) => string[]
  vaultRootTrust: () => VaultRootTrust
  vaultWriteQueueFor: (root: string) => VaultWriteQueue
  vaultWriteQueues: { existing: (root: string) => VaultWriteQueue | undefined }
  walkSessionFiles: (root: string) => Promise<string[]>
  windowVaultAccess: WindowVaultAccess
}

export function registerVaultIpc(ipc: IpcLike, deps: VaultIpcDeps): void {
  ipc.handle('vault:choose', async (_event, optionsArg?: { initialPath?: string }) => {
    const initialPath = typeof optionsArg?.initialPath === 'string' && optionsArg.initialPath.trim()
      ? optionsArg.initialPath.trim()
      : undefined
    const options: OpenDialogOptions = {
      title: 'Choose a Poutine vault',
      message: 'Choose your vault: the folder where Poutine keeps your notes, tasks, projects and people as plain-text files.',
      buttonLabel: 'Open Vault',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      ...(initialPath ? { defaultPath: initialPath } : {}),
    }
    const result = await deps.showOpenDialogWithParent(options)
    const chosen = result.canceled ? null : result.filePaths[0] ?? null
    const root = chosen && await deps.confirmCloudVaultFolder(chosen) ? chosen : null
    deps.grantVaultRoot(root)
    return root
  })

  ipc.handle('vault:openShared', async (_event, request: { remoteUrl: string; username?: string; token?: string }) => {
    const remoteUrl = request.remoteUrl.trim()
    if (!remoteUrl) throw new Error('Enter the shared vault\'s address.')
    const result = await deps.showOpenDialogWithParent({
      title: 'Choose where to put the shared vault',
      message: 'Poutine makes a folder here for the shared vault, named after its repository.',
      buttonLabel: 'Open Shared Vault Here',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      defaultPath: app.getPath('documents'),
    })
    const parent = result.canceled ? null : result.filePaths[0] ?? null
    if (!parent || !await deps.confirmCloudVaultFolder(parent)) return { ok: false as const, reason: 'cancelled' as const }
    const target = freeSharedVaultTarget(parent, sharedVaultFolderName(remoteUrl), existsSync)
    const reply = await deps.requestLanSyncResponse(
      'remote_clone',
      (event) => event.kind === 'remote_sync_status' ? { value: event } : undefined,
      {
        timeoutMs: 15 * 60_000,
        timeoutMessage: 'The shared vault did not finish downloading within 15 minutes.',
        fields: { remoteUrl, repoPath: target, ...(request.username?.trim() ? { remoteUsername: request.username.trim() } : {}), ...(request.token?.trim() ? { remoteToken: request.token.trim() } : {}) },
      },
    )
    if (reply.status === 'error' || !reply.vaultId) throw new Error(reply.message ?? 'The shared vault could not be opened.')
    deps.grantVaultRoot(target)
    await deps.markOpenedVaultShared(target)
    return { ok: true as const, path: target, vaultId: reply.vaultId }
  })

  ipc.handle('vault:defaultNewVaultLocation', () => deps.vaultCreator.defaultNewVaultLocation())

  ipc.handle('vault:create', (_event, request?: CreateVaultRequest) => deps.vaultCreator.createVault({ location: request?.location === 'choose' ? 'choose' : 'default' }))

  ipc.handle('vault:chooseEvalFile', async (_event, rootInput: unknown, kindInput: unknown = 'eval') => {
    // SEC-1: the dialog opens in a trusted vault's eval folder, for a known kind only.
    if (typeof rootInput !== 'string') throw new Error('The vault folder must be a path.')
    const root = await deps.assertTrustedVaultRoot(rootInput)
    const kind = taskEvalNavTabs.find((candidate) => candidate === kindInput)
    if (!kind) throw new Error('Unknown eval file kind.')
    const copy = deps.evalOpenDialogCopy(kind)
    return grantOpenDialogFile(deps.importReadRoots, deps.showOpenDialogWithParent, {
      title: copy.title,
      message: copy.message,
      buttonLabel: copy.buttonLabel,
      defaultPath: deps.vaultEvalArtifactDirectory(root, kind),
      filters: kind === 'test-gen' ? [{ name: 'TOML', extensions: ['toml'] }] : [{ name: 'JSON', extensions: ['json'] }],
    })
  })

  ipc.handle('vault:listMarkdown', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    if (!existsSync(trustedRoot)) return []
    const files = await deps.walkSessionFiles(trustedRoot)
    return Promise.all(
      files.map(async (path) => {
        const info = await stat(path)
        return { path, updatedAt: osTimeIso(osTime(info.mtime)) }
      }),
    )
  })

  ipc.handle('vault:listFiles', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return walkVaultFileEntries(trustedRoot)
  })

  ipc.handle('vault:listDirectory', async (event, root: string, path: string) => listVaultDirectory(await deps.assertSenderVaultRoot(event.sender.id, root), path))

  ipc.handle('vault:listChatFiles', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return deps.listJsonFiles(vaultChatFilesDirectory(trustedRoot))
  })

  ipc.handle('vault:listEvalFiles', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const [pairs, evals] = await Promise.all([
      deps.listJsonFiles(join(trustedRoot, 'pairs')),
      deps.listJsonFiles(join(trustedRoot, 'evals')),
    ])
    return [...pairs, ...evals]
  })

  ipc.handle('vault:readFile', async (event, path: string) => (await readFileNoFollow(await deps.assertSenderReadableFilePath(event.sender.id, path))).toString('utf8'))

  ipc.handle('vault:readFileTail', async (event, path: string, maxBytes: number) => readFileTailNoFollow(await deps.assertSenderReadableFilePath(event.sender.id, path), maxBytes))

  // A Buffer (itself a Uint8Array), not Array.from(...) — a plain number[]
  // costs roughly 8 bytes or more per byte through structured clone, which
  // ballooned memory for large attachments (reports/data-views.md finding 14).
  // The bytes come from the fd opened without following a swapped-in link (SEC-1).
  ipc.handle('vault:readBinaryFile', async (event, path: string) => readFileNoFollow(await deps.assertSenderReadableFilePath(event.sender.id, path)))

  // A stat of the opened fd, not a byte prefix (E5-4). Absent is false; anything else rejects.
  // The same read, with an absent file answered as null: the renderer asks this where absent is normal, so the log keeps only real failures (A7).
  ipc.handle('vault:readFileIfPresent', async (event, path: string) => {
    const trustedPath = await deps.assertSenderReadableFilePath(event.sender.id, path)
    try {
      return (await readFileNoFollow(trustedPath)).toString('utf8')
    } catch (error) {
      if (isMissingFileError(error)) return null
      throw error
    }
  })

  ipc.handle('vault:fileExists', async (event, path: string) => regularFileExistsNoFollow(await deps.assertSenderReadableFilePath(event.sender.id, path)))

  // Every renderer file write is one job of its vault's write queue (electron/vaultWriteQueue.ts,
  // STORE-9), after the SEC-1 path trust; the sender's id lets the queue tell that window its
  // own write apart from another window's (STORE-2).
  ipc.handle('vault:appendFile', async (event, path: string, content: string) => {
    if (typeof content !== 'string') throw new Error('A vault append needs text content.')
    const { trustedPath, root } = await deps.senderVaultFile(event.sender.id, path)
    const queuePath = deps.vaultQueuePath(root, trustedPath)
    // PV7: the runtime debug log rotates at 5 MB before it grows past it (electron/vaultLogRetention.ts).
    if (isRuntimeDebugLogPath(queuePath)) await rotateRuntimeDebugLog(root).catch((error: unknown) => poutineElectronLogger.exception('vault_log_retention.rotate_failed', error))
    return deps.vaultWriteQueueFor(root).append(queuePath, content, event.sender.id)
  })

  ipc.handle('vault:writeFile', async (event, path: string, content: string) => {
    const result = await deps.queueTrustedVaultTextWrite(event.sender.id, path, content, {})
    // An unconditional write has no precondition to fail: a failure here is a bug, so it throws (R14).
    if (!result.ok) throw new Error(`An unconditional vault write reported a precondition failure (${result.reason}).`)
    return { ok: true }
  })

  // `expectedRevision` null (or anything that is not a revision) is create-if-absent.
  ipc.handle('vault:writeFileIfUnchanged', async (event, path: string, content: string, expectedRevision: unknown) =>
    deps.queueTrustedVaultTextWrite(event.sender.id, path, content, typeof expectedRevision === 'string' ? { expectedRevision } : { createOnly: true }))

  // The one text-write path for settings, config, chat, conflict-inbox, tracker-mirror and eval files.
  // `attribution`: an agent run's bridge tags its own writes with the run id (FR87).
  ipc.handle('vault:queueTextWrite', async (event, path: string, content: string, condition: unknown, attribution?: unknown) =>
    deps.queueTrustedVaultTextWrite(event.sender.id, path, content, vaultTextWriteConditionFromIpc(condition), vaultWriteAttributionFromIpc(attribution)))

  ipc.handle('vault:writeBinaryFile', async (event, path: string, bytes: Uint8Array, attribution?: unknown) => {
    const { trustedPath, root } = await deps.senderVaultFile(event.sender.id, path)
    const buffer = bufferFromBinaryPayload(bytes)
    return deps.vaultWriteQueueFor(root).writeBinary(deps.vaultQueuePath(root, trustedPath), buffer, event.sender.id, undefined, vaultWriteAttributionFromIpc(attribution))
  })

  ipc.handle('vault:deleteFile', async (event, path: string, attribution?: unknown) => {
    const { trustedPath, root } = await deps.senderVaultFile(event.sender.id, path)
    return deps.vaultWriteQueueFor(root).delete(deps.vaultQueuePath(root, trustedPath), event.sender.id, undefined, vaultWriteAttributionFromIpc(attribution))
  })

  // One delete operation's batch (plan 59): every path trusted in the sender's vault, one queue job.
  ipc.handle('vault:fileBatch', async (event, root: string, rawOps: unknown) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const inside = async (path: string) => {
      const file = await deps.senderVaultFile(event.sender.id, join(trustedRoot, path))
      if (!sameVaultRoot(file.root, trustedRoot)) throw new Error('A vault batch stays inside one vault.')
      return deps.vaultQueuePath(trustedRoot, file.trustedPath)
    }
    const ops: VaultFileOp[] = []
    for (const op of vaultBatchOpsFromIpc(rawOps)) {
      if (op.type === 'move') ops.push({ ...op, from: await inside(op.from), to: await inside(op.to) })
      else ops.push({ ...op, path: await inside(op.path) })
    }
    const result = await deps.vaultWriteQueueFor(trustedRoot).batch(ops, event.sender.id)
    if (result.ok) return { ok: true as const }
    // Closed reasons, one literal each: the channel's type is `'changed' | 'exists'`.
    return result.reason === 'exists'
      ? { ok: false as const, reason: 'exists' as const, failedOp: result.failedOp }
      : { ok: false as const, reason: 'changed' as const, failedOp: result.failedOp }
  })

  ipc.handle('vault:pathExists', async (event, path: string) => {
    const { trustedPath } = await deps.senderVaultFile(event.sender.id, path)
    return pathExistsNoFollow(trustedPath)
  })

  ipc.handle('vault:moveFile', async (event, fromPath: string, toPath: string) => {
    const { trustedPath: trustedFromPath, root } = await deps.senderVaultFile(event.sender.id, fromPath)
    const { trustedPath: trustedToPath, root: toRoot } = await deps.senderVaultFile(event.sender.id, toPath)
    // Both ends in one queue: never a rename from one vault into another (or into a nested vault).
    if (!sameVaultRoot(toRoot, root)) throw new Error('Move destination must be inside the same vault.')
    return deps.vaultWriteQueueFor(root).move(deps.vaultQueuePath(root, trustedFromPath), deps.vaultQueuePath(root, trustedToPath), event.sender.id)
  })

  // A move whose source is absent answers `moved: false` (an object with no asset folder), the same trust checks as vault:moveFile (A7).
  ipc.handle('vault:moveFileIfPresent', async (event, fromPath: string, toPath: string) => {
    const { trustedPath: trustedFromPath, root } = await deps.senderVaultFile(event.sender.id, fromPath)
    const { trustedPath: trustedToPath, root: toRoot } = await deps.senderVaultFile(event.sender.id, toPath)
    if (!sameVaultRoot(toRoot, root)) throw new Error('Move destination must be inside the same vault.')
    try {
      await deps.vaultWriteQueueFor(root).move(deps.vaultQueuePath(root, trustedFromPath), deps.vaultQueuePath(root, trustedToPath), event.sender.id)
      return { ok: true as const, moved: true }
    } catch (error) {
      if (isMissingFileError(error)) return { ok: true as const, moved: false }
      throw error
    }
  })

  // SD3: the vault's commit health (a window opened after a failure), and the notice's Retry.
  ipc.handle('vault:commitHealth', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return deps.vaultWriteQueues.existing(trustedRoot)?.commitHealth() ?? { state: 'ok' }
  })

  ipc.handle('vault:retryCommits', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return deps.vaultWriteQueueFor(trustedRoot).retryCommits()
  })

  ipc.handle('vault:keepChatsLocal', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return keepChatsLocal(trustedRoot) ? { ok: true as const } : { ok: false as const, reason: 'no-repository' as const }
  })

  ipc.handle('vault:historyHasChats', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    // A failed log must not read as "no chats": it rejects, and Connect refuses on a rejection.
    const log = await runGit(trustedRoot, ['log', '-1', '--format=%H', '--all', '--', 'chat'])
    if (log.code !== 0) throw new Error(log.stderr.trim() || 'The vault history could not be read.')
    return log.stdout.trim().length > 0
  })

  ipc.handle('vault:flushGitCommits', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    // R14: a commit that failed stays pending for the queue's next commit; the caller learns it failed.
    const flushed = await deps.flushWorkspaceGitCommit(trustedRoot)
    if (!flushed.ok) throw new Error(flushed.reason)
    return { ok: true as const }
  })

  ipc.handle('vault:gitHistory', async (event, root: string, request?: { limit?: number; cursor?: string }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    if (!existsSync(join(trustedRoot, '.git'))) return { ok: true, entries: [], hasMore: false }
    const log = await runGit(trustedRoot, vaultGitHistoryLogArgs(request))
    if (log.code !== 0) {
      const reason = log.stderr.trim() || log.stdout.trim()
      if (gitStderrFailure(reason) === 'no-commits') return { ok: true, entries: [], hasMore: false }
      return { ok: false, reason: 'history-failed' }
    }
    return { ok: true, ...gitHistoryPageFromEntries(deps.parseVaultGitHistory(log.stdout), request) }
  })

  ipc.handle('vault:objectGitHistory', async (event, root: string, path: string, request?: { limit?: number; cursor?: string }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const { trustedPath } = await deps.senderVaultFile(event.sender.id, path)
    const relativePath = gitHistoryRelativePath(trustedRoot, trustedPath)
    if (!relativePath) return { ok: false, reason: 'outside-vault' }
    if (!existsSync(join(trustedRoot, '.git'))) return { ok: true, entries: [], hasMore: false }
    const log = await runGit(trustedRoot, objectGitHistoryLogArgs(relativePath, request))
    if (log.code !== 0) {
      const reason = log.stderr.trim() || log.stdout.trim()
      if (gitStderrFailure(reason) === 'no-commits') return { ok: true, entries: [], hasMore: false }
      return { ok: false, reason: 'history-failed' }
    }
    // Each entry carries the file's path in that revision and marks the commit that deleted it (FR83).
    return { ok: true, ...gitHistoryPageFromEntries(parseObjectGitHistory(log.stdout, relativePath), request) }
  })

  ipc.handle('vault:objectGitVersion', async (event, root: string, path: string, revision: string) => {
    return objectGitVersionAnswer(await deps.readGitObjectVersion(await deps.assertSenderVaultRoot(event.sender.id, root), (await deps.senderVaultFile(event.sender.id, path)).trustedPath, revision))
  })

  ipc.handle('vault:objectGitRestoreStatus', async (event, root: string, path: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const { trustedPath } = await deps.senderVaultFile(event.sender.id, path)
    const relativePath = gitHistoryRelativePath(trustedRoot, trustedPath)
    if (!relativePath) return { ok: false, reason: 'outside-vault' }
    const status = await deps.gitDirtyWorkspacePaths(trustedRoot)
    if (!status.ok) return status
    // Only the restored file blocks its restore (FR84).
    const blocking = restoreBlockingPaths(status.dirtyPaths, relativePath)
    return { ok: true, clean: blocking.length === 0, dirtyPaths: blocking }
  })

  ipc.handle('vault:restoreObjectGitVersion', async (event, root: string, path: string, revision: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const { trustedPath, root: fileRoot } = await deps.senderVaultFile(event.sender.id, path)
    if (!sameVaultRoot(fileRoot, trustedRoot)) return { ok: false, reason: 'outside-vault' }
    return deps.vaultWriteQueueFor(trustedRoot).run('history-restore', async ({ writeText, writeBinary }) => {
      const version = await deps.readGitObjectVersion(trustedRoot, trustedPath, revision)
      if (!version.ok) return version
      // Never an empty version over the current object (FR83): it would no longer parse.
      // A binary version is its exact bytes, restored as they are.
      if ('content' in version) {
        const refusal = historyRestoreRefusal(version.content)
        if (refusal) return refusal === 'version-missing'
          ? { ok: false as const, reason: 'version-missing' }
          : { ok: false as const, reason: 'version-empty' }
      }
      const status = await deps.gitDirtyWorkspacePaths(trustedRoot)
      if (!status.ok) return status
      const relativePath = gitHistoryRelativePath(trustedRoot, trustedPath)
      if (restoreBlockingPaths(status.dirtyPaths, relativePath).length > 0) return { ok: false, reason: 'unsaved-changes' }
      // A `write` op of this job: the durable, symlink-refusing writer and the text-write
      // invariants every queue write goes through (electron/vaultDurableWrite.ts, SEC-1, STORE-4).
      // A binary file gets back its exact bytes, never decoded text.
      if ('binary' in version) await writeBinary(deps.vaultQueuePath(trustedRoot, trustedPath), version.bytes, 'restore')
      else await writeText(deps.vaultQueuePath(trustedRoot, trustedPath), version.content, 'restore')
      return objectGitVersionAnswer(version)
    })
  })

  ipc.handle('vault:indexedCopyOriginal', async (event, vaultId: unknown, root: string) => {
    if (typeof vaultId !== 'string' || !vaultId) return null
    return deps.indexServiceHost.copiedVaultOriginal(vaultId, await deps.assertSenderVaultRoot(event.sender.id, root))
  })

  ipc.handle('vault:appendLog', async (event, root: string, entries: Array<Record<string, unknown>>) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return deps.queueDerivedStateOperation(trustedRoot, async () => {
      await deps.pruneVaultDayLogsDaily(trustedRoot).catch((error: unknown) => poutineElectronLogger.exception('vault_log_retention.prune_failed', error))
      const logPath = join(trustedRoot, '.poutine', 'logs', `${localDateKey()}.log`)
      // SEC-7: renderer-supplied log entries are redacted before they are persisted.
      await appendRedactedLogEntries(logPath, Array.isArray(entries) ? entries.filter((entry) => entry && typeof entry === 'object') : [], 'day-log-pruner')
      return { ok: true, path: logPath, count: Array.isArray(entries) ? entries.length : 0 }
    })
  })

  ipc.handle('vault:trust-known', async (_event, root: unknown) => {
    const requested = typeof root === 'string' ? root : ''
    // A folder main already granted (the chooser) is mountable by its stamped id, registered or not yet.
    const trust = grantedVaultRootForMount(requested, (candidate) => deps.vaultRootTrust().has(candidate), readVaultSettingsYamlSync)
      ?? knownVaultRootForMount(await deps.readAppSettings(), requested, readVaultSettingsYamlSync)
    // A refused folder rejects with the reason the user reads (R14).
    if (!trust.ok) throw new Error(knownVaultRefusalMessage(trust))
    deps.vaultRootTrust().grantForSession(trust.root)
    return { root: trust.root, vaultId: trust.vaultId }
  })

  ipc.handle('vault:watch', async (event, root: string): Promise<VaultWatchResult> => {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    // A vault folder that was moved, renamed or deleted (or a disk not mounted), or one Poutine
    // may not read and write, is not opened: the window shows the reason's copy and action, and
    // nothing re-creates it (SE2, SE3).
    const availability = vaultFolderAvailability(trustedRoot)
    if (availability === 'missing') return { ok: false, reason: 'missing' }
    if (availability === 'permission') return { ok: false, reason: 'permission' }
    if (availability === 'io') return { ok: false, reason: 'io' }
    // IN10: a vault of an older format does not open; one of an unknown or newer format opens
    // read-only (its queue refuses every write) with nothing repaired, committed or stamped.
    const queue = deps.vaultWriteQueueFor(trustedRoot)
    const format = await openVaultFormat(trustedRoot, queue, app.getVersion())
    if (format.state.kind === 'refused') return { ok: false, reason: 'older-format' }
    // The window may read and write the vault from now on, also when another instance owns it.
    deps.windowVaultAccess.mount(trustedRoot, event.sender.id)
    // Don't manage a vault another live instance already owns — skip file-watch + git
    // snapshot/commit so the two don't race the .git/index. The renderer surfaces the
    // conflict as a vault warning.
    const claim = deps.claimVaultInstanceLock(trustedRoot)
    if (!claim.ok) {
      return { ok: false, reason: 'locked-by-instance', ownerPid: claim.ownerPid }
    }
    // Mount before the repair returns. Conflict listing and the helper configure use this mount,
    // and the repair can sit on the repo write lock long enough that the inbox would stay empty (SEC-1).
    deps.vaultMounts.mount(trustedRoot, event.sender.id)
    // A read-only vault (IN10) gets no repair, stamp, recovery or snapshot: its queue refuses them.
    if (format.state.kind === 'writable') {
      // The vault-open repair is one job of the vault's write queue, so no write or commit of
      // another window runs inside it (STORE-9). The watch answer does not wait for it: the
      // index catch-up still waits until the snapshot below is queued (STORE-11).
      let restoreRecovered = true
      const opened = deps.vaultOpenBarrier.begin(trustedRoot)
      const sender = event.sender
      void (async () => {
        // What a restore a kill interrupted left in its leftovers folder: the window's vault-open notice.
        let restoreLeftovers: RestoreLeftovers | undefined
        try {
          await queue.run('vault-open', async (context) => {
            // A restore a kill interrupted mid `.git` swap is finished before any git call on this
            // vault, including the `git init` below, which would otherwise make a fresh repo (SYNC-4).
            // A failed checkout leaves the cleared tree uncommitted: the open snapshot below stays off.
            restoreLeftovers = await deps.gitRepoBackupStore.recoverInterruptedRestore(trustedRoot)
              .catch((error: unknown) => {
                restoreRecovered = false
                poutineElectronLogger.exception('backup_restore.recover_interrupted_failed', error)
                return undefined
              })
            await deps.ensureWorkspaceGitRepo(trustedRoot)
            if (format.stamp) await stampVaultFormatMarker(context)
            // Temp files of saves a kill interrupted (electron/vaultDurableWrite.ts).
            // best-effort: temp files of interrupted saves are removed at vault open
            await removeStaleVaultTempFiles(trustedRoot).catch(() => undefined)
          })
          // An agent run a kill or crash interrupted: release its sync hold and log it before the
          // vault-open snapshot (a `snapshot` job) commits the files it had written.
          void queue.run('agent-recovery', () => deps.agentRunServices.recoverAbandonedRuns(trustedRoot))
            .catch((error: unknown) => poutineElectronLogger.exception('agent_run.recover_abandoned_failed', error))
          if (restoreRecovered) {
            void queue.snapshot()
              .catch((error: unknown) => poutineElectronLogger.exception('git_autocommit.snapshot_failed', error))
          }
        } catch (error) {
          poutineElectronLogger.exception('vault_open.repair_failed', error)
        } finally {
          // The index's vault-open catch-up queues its job from here on, behind the snapshot.
          opened()
        }
        if (restoreLeftovers && !sender.isDestroyed()) sendIpcEvent(sender, 'app:notice', restoreLeftoversNoticeEvent(trustedRoot, restoreLeftovers))
      })()
    }
    deps.openVaultInIndexService(trustedRoot)
    if (format.state.kind === 'read-only') return { ok: true, readOnly: format.state.message }
    return { ok: true }
  })

  ipc.handle('vault:unwatch', async (event, root: string) => {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    deps.windowVaultAccess.unmount(trustedRoot, event.sender.id)
    // A window can hold one vault twice for a moment. The late unwatch of the first
    // must not drop the mount, the index grant, or the instance lock of the second.
    if (deps.windowVaultAccess.stillHolds(trustedRoot, event.sender.id)) return { ok: true }
    const result = deps.vaultMounts.unmount(trustedRoot, event.sender.id)
    await deps.revokeIndexServiceVault(event.sender.id, trustedRoot)
    if (result.stopped) {
      await deps.flushWorkspaceGitCommit(trustedRoot)
      deps.releaseVaultInstanceLock(trustedRoot)
      // Removed from the registry while this window still showed it: its rows go now.
      deps.forgetVaultsTheDeviceNoLongerKnows([trustedRoot], deps.vaultRegistryPathsFromSettings(await deps.readAppSettings()))
    }
    return { ok: true }
  })
}
