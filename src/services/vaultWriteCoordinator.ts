import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { fnv1a32Hex } from '../domain/fnv1a'
import { unknownErrorMessage } from '../domain/unknownText'
import { deletedObjectMutationResult, movedPathMutationResult, updatedObjectMutationResult, type VaultMutationError, type VaultObjectMutationResult } from './vaultMutationTypes'
import * as vault from './vault'
import type { SaveObjectOptions } from './vaultSaveBoundary'
import { type VaultWriteAttribution } from './vaultWritePrecondition'
import { deleteVaultFileNow, moveVaultFileNow, writeVaultFileNow, type VaultFileWriteOptions } from './vaultFileJobs'
import { poutineRuntimeLogger } from './logger'
import { serialChain } from '../domain/keyedSerial'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/** After this long a write still running is reported as slow (it is never failed for it). */
const defaultVaultWriteTimeoutMs = 30_000

/**
 * The renderer's client of the vault's write queue. On desktop the authoritative queue is
 * Electron main's (electron/vaultWriteQueue.ts, STORE-9): one per vault for every window,
 * which serializes every file write with the git commits and commits each write exactly
 * once. This coordinator keeps the window's own ordering (a write's read-model update runs
 * before the next write starts), its optimistic UI state and its read-model application;
 * it never commits.
 */
export type VaultWriteCoordinatorHooks = {
  applyReadModelMutation?: (result: VaultObjectMutationResult) => Promise<void>
  /** Last step of an object save or delete job, after the read-model hook.
   *  Must not await coordinator jobs (it runs inside one). */
  afterObjectMutation?: (result: VaultObjectMutationResult, content?: string) => void
  /** `flush()`'s last step: wait until the platform's vault write queue ran and committed
   *  every write submitted so far (Electron: `flushVaultGitCommits`, the queue's drain). */
  drainVaultQueue?: () => Promise<void>
  /** A write still running after `timeoutMs` (it waits behind a sync's writes, say): told,
   *  never failed. Its promise settles with the write's real outcome when it lands. */
  onSlowWrite?: (elapsedMs: number) => void
}

export type VaultWriteCoordinator = {
  saveObject: (root: string, kind: ObjectKind, object: WorkspaceObject) => Promise<{ path: string; content: string }>
  deleteObject: (root: string, kind: ObjectKind, id: string) => Promise<{ path: string }>
  saveObjectMutation: (root: string, kind: ObjectKind, object: WorkspaceObject, generation: number, options?: SaveObjectOptions) => Promise<VaultObjectMutationResult>
  deleteObjectMutation: (root: string, kind: ObjectKind, id: string, generation: number, attribution?: VaultWriteAttribution) => Promise<VaultObjectMutationResult>
  movePathMutation: (root: string, oldRelativePath: string, newRelativePath: string, generation: number) => Promise<VaultObjectMutationResult>
  /** A vault file that is not a workspace object (a binary asset, a raw text file):
   *  one job. Text with `expectedText` is compare-before-write. */
  writeVaultFile: (root: string, path: string, content: string | Uint8Array, options?: VaultFileWriteOptions) => Promise<VaultFileJobResult>
  /** Moves a file into or within the vault (an attachment's staged upload). */
  moveVaultFile: (root: string, fromPath: string, toPath: string) => Promise<VaultFileJobResult>
  /** Deletes a non-object vault file or folder (an asset). */
  deleteVaultFile: (root: string, path: string, attribution?: VaultWriteAttribution) => Promise<VaultFileJobResult>
  /** A bulk writer's own job (an import, a migration) that indexes and publishes
   *  what it wrote itself: serialized with every other write, no per-file hooks. */
  runJob: <T>(root: string, job: () => Promise<T>) => Promise<T>
  flush: () => Promise<void>
  /** How many jobs have failed so far: a flush that must not lose an edit (a vault switch)
   *  compares it before and after, since a panel's save resolves once dispatched (STORE-4). */
  failedWriteCount?: () => number
  /** The newest failure of the writes aimed at `target` (`vaultWriteTarget`, or a file job's path)
   *  after the `since`th failure, so a caller that cares about one path is not held by another's. */
  failureSince?: (target: string, since: number) => string | undefined
}

/** The target an object write is recorded under; a vault file job's target is its path. */
export function vaultWriteTarget(kind: ObjectKind, id: string): string {
  return `${kind}:${id}`
}

type VaultFileJobResult = {
  path: string
  gitStatus: VaultObjectMutationResult['gitStatus']
  errors: VaultMutationError[]
}

export function createVaultWriteCoordinator(options: { timeoutMs?: number; hooks?: VaultWriteCoordinatorHooks } = {}): VaultWriteCoordinator {
  const chain = serialChain({ onFailure: () => { failedWrites += 1 } })
  // A failure is final for that write alone: surfaced through that write's promise, it
  // never blocks later writes. A slow write is not a failure (STORE-9): the queue may run
  // it late, behind a sync's writes, so its caller waits for the real outcome; reporting a
  // failed save for a write that then lands would make the UI lie and retry a landed save.
  const timeoutMs = options.timeoutMs ?? defaultVaultWriteTimeoutMs
  const hooks = options.hooks ?? {}
  let failedWrites = 0
  const failuresByTarget = new Map<string, { count: number; message: string }>()

  /**
   * One job per write: the file write (a job of main's vault write queue), then
   * (`after`) the read-model mutation that belongs to it. The next job starts only
   * when both are done, so a write never overlaps the previous write's index update,
   * and `flush()` resolves only after main's queue committed the last write (STORE-9).
   * A file write still running after `timeoutMs` is reported as slow and waited for; the
   * read-model hook reports its own failures.
   */
  function enqueue<T, R = T>(write: () => Promise<T>, after?: (written: T) => Promise<R>, target?: string): Promise<R> {
    const run = async (): Promise<R> => {
      try {
        const written = await reportingSlowWrite(write(), timeoutMs, hooks.onSlowWrite)
        const result = after ? await after(written) : written as unknown as R
        if (target) failuresByTarget.delete(target)
        return result
      } catch (error) {
        // The chain counts this failure just after the job settles: this one is the next count.
        if (target) failuresByTarget.set(target, { count: failedWrites + 1, message: unknownErrorMessage(error) })
        throw error
      }
    }
    return chain.run(run)
  }

  function saveObjectMutationWithRaw(root: string, kind: ObjectKind, object: WorkspaceObject, generation: number, options?: SaveObjectOptions) {
    return enqueue(
      () => options ? vault.saveWorkspaceObject(root, kind, object, options) : vault.saveWorkspaceObject(root, kind, object),
      async (writeResult) => {
        notifyVaultObjectCommitted()
        const mutationResult = await finalizeMutationResult(
          updatedObjectMutationResult(root, kind, object.id, relativeVaultPath(root, writeResult.path), generation, fnv1a32Hex(writeResult.content)),
          hooks,
        )
        runAfterObjectMutation(hooks, mutationResult, writeResult.content)
        return { writeResult, mutationResult }
      },
      vaultWriteTarget(kind, object.id),
    )
  }

  function deleteObjectMutationWithRaw(root: string, kind: ObjectKind, id: string, generation: number, attribution: VaultWriteAttribution = {}) {
    return enqueue(
      () => vault.deleteWorkspaceObject(root, kind, id, attribution),
      async (writeResult) => {
        notifyVaultObjectCommitted()
        const mutationResult = await finalizeMutationResult(
          deletedObjectMutationResult(root, kind, id, relativeVaultPath(root, writeResult.path), generation),
          hooks,
        )
        runAfterObjectMutation(hooks, mutationResult)
        return { writeResult, mutationResult }
      },
      vaultWriteTarget(kind, id),
    )
  }

  function movePathMutation(root: string, oldRelativePath: string, newRelativePath: string, generation: number) {
    return enqueue(
      () => vault.moveVaultPath(root, oldRelativePath, newRelativePath),
      async () => {
        notifyVaultObjectCommitted()
        return finalizeMutationResult(movedPathMutationResult(root, oldRelativePath, newRelativePath, generation), hooks)
      },
    )
  }

  /** Non-object files are not indexed: the job is the write (main's queue commits it). */
  function fileJob(path: string, write: () => Promise<unknown>): Promise<VaultFileJobResult> {
    return enqueue(write, () => {
      notifyVaultObjectCommitted()
      return Promise.resolve({ path, gitStatus: 'not-run' as const, errors: [] })
    }, path)
  }

  return {
    writeVaultFile(_root, path, content, options) {
      return fileJob(path, () => writeVaultFileNow(path, content, options))
    },
    moveVaultFile(_root, fromPath, toPath) {
      return fileJob(toPath, () => moveVaultFileNow(fromPath, toPath))
    },
    deleteVaultFile(_root, path, attribution) {
      return fileJob(path, () => deleteVaultFileNow(path, attribution))
    },
    runJob(_root, job) {
      return enqueue(job)
    },
    async saveObject(root, kind, object) {
      const { writeResult } = await saveObjectMutationWithRaw(root, kind, object, 0)
      return writeResult
    },
    async saveObjectMutation(root, kind, object, generation, options) {
      const { mutationResult } = await saveObjectMutationWithRaw(root, kind, object, generation, options)
      return mutationResult
    },
    async deleteObject(root, kind, id) {
      const { writeResult } = await deleteObjectMutationWithRaw(root, kind, id, 0)
      return writeResult
    },
    async deleteObjectMutation(root, kind, id, generation, attribution) {
      const { mutationResult } = await deleteObjectMutationWithRaw(root, kind, id, generation, attribution)
      return mutationResult
    },
    movePathMutation,
    async flush() {
      await chain.settled()
      await hooks.drainVaultQueue?.()
    },
    failedWriteCount: () => failedWrites,
    failureSince: (target, since) => {
      const failure = failuresByTarget.get(target)
      return failure && failure.count > since ? failure.message : undefined
    },
  }
}

function runAfterObjectMutation(hooks: VaultWriteCoordinatorHooks, result: VaultObjectMutationResult, content?: string) {
  try {
    hooks.afterObjectMutation?.(result, content)
  } catch {
    // best-effort: a follow-up must not fail the write it follows
  }
}

async function finalizeMutationResult(
  baseResult: VaultObjectMutationResult,
  hooks: VaultWriteCoordinatorHooks,
): Promise<VaultObjectMutationResult> {
  let result = baseResult
  if (hooks.applyReadModelMutation) {
    try {
      await hooks.applyReadModelMutation(result)
      result = { ...result, readModelStatus: 'applied' }
    } catch (error) {
      result = {
        ...result,
        readModelStatus: 'failed-index-update-object-save-applied',
        errors: [...result.errors, mutationError('read-model', error, result.relativePath)],
      }
    }
  }
  return result
}

function mutationError(scope: VaultMutationError['scope'], error: unknown, path?: string): VaultMutationError {
  return {
    scope,
    path,
    message: unknownErrorMessage(error, 'Unknown mutation error.'),
  }
}

function relativeVaultPath(root: string, path: string) {
  const normalizedRoot = trimTrailingSlashes(root)
  return path.startsWith(`${normalizedRoot}/`) ? path.slice(normalizedRoot.length + 1) : path
}

// Signal that the vault committed an object change so the LAN sync status shows it
// pending at once (see VAULT_OBJECT_COMMITTED_EVENT in app/lanSyncWindowEvents; the
// native LAN drivers push the commit themselves). Best-effort and side-effect-free if
// no one listens (e.g. tests, or LAN sync unavailable).
function notifyVaultObjectCommitted() {
  if (typeof window === 'undefined') return
  try { dispatchTypedEvent('poutine:vault-object-committed', window) } catch {
    // best-effort: a window that rejects the event still committed the object
  }
}

/** `promise` as it settles; past `timeoutMs` still running, it is logged and reported slow. */
function reportingSlowWrite<T>(promise: Promise<T>, timeoutMs: number, onSlowWrite?: (elapsedMs: number) => void): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  const timer = setTimeout(() => {
    poutineRuntimeLogger.warn('vault_write.slow', { elapsedMs: timeoutMs })
    onSlowWrite?.(timeoutMs)
  }, timeoutMs)
  const clear = () => clearTimeout(timer)
  void (async () => {
    try {
      await promise
    } catch {
      // best-effort: the slow-write timer is cleared either way, and the caller still gets the error
    }
    return clear()
  })()
  return promise
}
