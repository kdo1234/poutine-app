import { existsSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { gitBlobId } from './agentRunGit'
import { blankOverwriteReason, objectFileKindForPath } from '../src/app/devInvariantRules'
import type { InvariantId, InvariantViolation } from '../src/platform/devInvariantTypes'
import { errorMessage } from '../src/domain/errors.ts'
import { diagnosticStack } from '../src/domain/limits'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { launchSeam } from './devOnlyEnv'
import { slashPath } from '../src/domain/vaultPathIdentity.ts'
import { nowDate, nowMs } from '../src/domain/dateKeys'

/**
 * Electron main's half of the debug-only invariant monitors (docs/testing-strategy.md,
 * "Invariant monitors"; the renderer half is src/app/devInvariants.ts). Main is the real
 * write boundary on desktop, so it checks:
 *   2 blank-overwrite  no text write replaces an object with content by a blank object;
 *   5 uncaught-error / unhandled-rejection in main;
 *   6 save-commit      every write that changes an object file is committed exactly once:
 *                      at least one commit, and no more commits of that file than writes.
 *                      A commit carries a write when the blob it records for the file is the
 *                      written content (by git blob id), never by timing. Every commit is a
 *                      job of the vault write queue (electron/vaultWriteQueue.ts), so a write
 *                      never lands between a commit's start and its `git add`; an external
 *                      edit (or the sync helper's merge) still can.
 * Enabled by POUTINE_INVARIANTS=1 (the Electron e2e harness, `npm run dev:temp`) or an
 * electron-vite dev run; never in a packaged app. Disabled, every hook is a no-op.
 * Violations go to the main log and to every window (`invariants:violation`), whose
 * renderer monitors add them to the vault's runtime diagnostics log and their list.
 */

export type MainInvariantMonitorOptions = {
  commitWindowMs?: number
  tickMs?: number
}

type Logger = { warn: (event: string, details?: Record<string, unknown>) => void }

type IpcMainLike = Pick<IpcRegistrar<unknown, { returnValue: unknown }>, 'handle' | 'on'>

export type MainInvariantMonitor = {
  enabled: boolean
  /** Before a text write to `path` inside vault `root` (reads the file it replaces). */
  beforeTextWrite: (root: string, path: string, content: string) => void
  /**
   * After a successful commit in `root`; `committedFiles` lists the files it changed
   * (vault-relative) with the blob id it recorded for each (`headCommitFiles`).
   */
  afterCommit: (root: string, committedFiles: () => Promise<CommittedFile[]>) => Promise<void>
  violations: () => InvariantViolation[]
  /** Wait (bounded) until every changed write is committed or overdue, then return every violation. */
  settle: (timeoutMs?: number) => Promise<InvariantViolation[]>
  tick: () => void
  stop: () => void
}

type PendingWrite = { root: string; relativePath: string; writes: number; commits: number; lastEventAt: number; blob: string }

/** A file a commit changed (vault-relative) and the blob id the commit records for it. */
export type CommittedFile = { path: string; blob: string }

type RunGit = (root: string, args: string[]) => Promise<{ code: number; stdout: string }>

/** The files the HEAD commit changed, with their new blob ids (deletions left out). */
export async function headCommitFiles(runGit: RunGit, root: string): Promise<CommittedFile[]> {
  const result = await runGit(root, ['diff-tree', '--no-commit-id', '-r', '--root', '-z', 'HEAD'])
  if (result.code !== 0) return []
  // `-z`: ":<old mode> <new mode> <old blob> <new blob> <status>" NUL "<path>" NUL, per file.
  const fields = result.stdout.split('\0')
  const files: CommittedFile[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const blob = fields[at]?.split(' ')[3] ?? ''
    if (/^[0-9a-f]+$/u.test(blob) && !/^0+$/u.test(blob)) files.push({ path: fields[at + 1] ?? '', blob })
  }
  return files
}

/** The blob HEAD records for a vault-relative file, or null when HEAD has no such file. */
export async function headFileBlob(runGit: RunGit, root: string, relativePath: string): Promise<string | null> {
  const result = await runGit(root, ['rev-parse', '--verify', '-q', `HEAD:${relativePath}`])
  return result.code === 0 ? result.stdout.trim() : null
}

export function mainInvariantMonitorsRequested(env: NodeJS.ProcessEnv, packaged: boolean) {
  if (packaged || launchSeam(env, 'POUTINE_INVARIANTS') === '0') return false
  return launchSeam(env, 'POUTINE_INVARIANTS') === '1' || Boolean(launchSeam(env, 'ELECTRON_RENDERER_URL'))
}

function slash(path: string) {
  return slashPath(path)
}

export function createMainInvariantMonitor(deps: {
  enabled: boolean
  ipcMain?: IpcMainLike
  logger: Logger
  /** What HEAD records for a file (`headFileBlob`): a write that changed the file but not the history has no commit to make. */
  headFileBlob: (root: string, relativePath: string) => Promise<string | null>
  broadcast?: (violation: InvariantViolation) => void
  options?: MainInvariantMonitorOptions
  /** Install process-level error listeners (off in unit tests). */
  processHandlers?: boolean
}): MainInvariantMonitor {
  const { enabled, ipcMain, logger } = deps
  // The preload asks synchronously at window creation, enabled or not.
  ipcMain?.on('invariants:enabled', (event) => { event.returnValue = enabled })
  const violations: InvariantViolation[] = []
  const noop: MainInvariantMonitor = {
    enabled: false,
    beforeTextWrite: () => undefined,
    afterCommit: () => Promise.resolve(),
    violations: () => [],
    settle: () => Promise.resolve([]),
    tick: () => undefined,
    stop: () => undefined,
  }
  if (!enabled) {
    ipcMain?.handle('invariants:settle', () => [])
    return noop
  }
  const options = { commitWindowMs: 10_000, tickMs: 5_000, ...deps.options }
  const pending = new Map<string, PendingWrite>()
  const byKey = new Set<string>()
  let sequence = 0

  function record(invariant: InvariantId, message: string, details: Record<string, unknown>, key = `${invariant}:${message}`) {
    if (byKey.has(key)) return
    byKey.add(key)
    const violation: InvariantViolation = { id: `main-${process.pid}-${++sequence}`, invariant, message, at: nowDate().toISOString(), process: 'main', details }
    violations.push(violation)
    logger.warn('invariant.violation', { invariant, message, ...details })
    deps.broadcast?.(violation)
  }

  function beforeTextWrite(root: string, path: string, content: string) {
    const kind = objectFileKindForPath(root, path)
    if (!kind) return
    let previous: string | null
    try {
      previous = existsSync(path) ? readFileSync(path, 'utf8') : null
    } catch {
      previous = null
    }
    const reason = blankOverwriteReason(kind, previous, content)
    const relativePath = slash(relative(root, path))
    if (reason) record('blank-overwrite', `${relativePath}: ${reason}`, { root, path: relativePath, kind }, `blank-overwrite:${path}`)
    if (previous === content) return
    const key = `${root}\u0000${relativePath}`
    const now = nowMs()
    const entry = pending.get(key) ?? { root, relativePath, writes: 0, commits: 0, lastEventAt: 0, blob: '' }
    entry.writes += 1
    entry.lastEventAt = now
    entry.blob = gitBlobId(content)
    pending.set(key, entry)
  }

  async function afterCommit(root: string, committedFiles: () => Promise<CommittedFile[]>) {
    let files: CommittedFile[]
    try {
      files = await committedFiles()
    } catch {
      // best-effort: a commit file list that cannot be read skips this commit's check
      return
    }
    for (const file of files) {
      const entry = pending.get(`${root}\u0000${slash(file.path)}`)
      // The commit carries the latest write only when it records the written bytes. One that
      // recorded other content (the file's earlier content, staged before the write) does not.
      if (!entry || file.blob !== entry.blob) continue
      entry.commits += 1
      entry.lastEventAt = nowMs()
    }
  }

  /**
   * A write can change the file on disk and not the history: a delete and its Undo both landed
   * before the delete's commit, so the commit found the bytes HEAD already records and made
   * nothing. Those bytes are committed. Git failing to answer is logged and counts as not recorded.
   */
  async function headRecordsWrite(entry: PendingWrite) {
    let recorded = false
    try {
      recorded = await deps.headFileBlob(entry.root, entry.relativePath) === entry.blob
    } catch (error) {
      logger.warn('invariant.head_unreadable', { path: entry.relativePath, reason: errorMessage(error) })
    }
    return recorded
  }

  async function evaluate(force: boolean) {
    const now = nowMs()
    for (const [key, entry] of [...pending]) {
      if (!force && now - entry.lastEventAt < options.commitWindowMs) continue
      pending.delete(key)
      if (entry.commits === 0) {
        if (await headRecordsWrite(entry)) continue
        record('save-commit', `${entry.relativePath} changed but was never committed`, { root: entry.root, path: entry.relativePath, writes: entry.writes }, `save-commit:${key}`)
      } else if (entry.commits > entry.writes) {
        record('save-commit', `${entry.relativePath} was committed ${entry.commits} times for ${entry.writes} write(s)`, { root: entry.root, path: entry.relativePath, writes: entry.writes, commits: entry.commits }, `save-commit-extra:${key}`)
      }
    }
  }

  function tick() {
    void evaluate(false)
  }

  async function settle(timeoutMs = 15_000) {
    const deadline = nowMs() + timeoutMs
    const waiting = () => [...pending.values()].some((entry) => entry.commits === 0 && nowMs() - entry.lastEventAt < options.commitWindowMs)
    while (nowMs() < deadline && waiting()) await new Promise((resolve) => { setTimeout(resolve, 100) })
    await evaluate(true)
    return [...violations]
  }

  const onUncaught = (error: Error) => record('uncaught-error', error.message, { stack: diagnosticStack(error.stack) })
  const onRejection = (reason: unknown) => record('unhandled-rejection', errorMessage(reason), { stack: reason instanceof Error ? diagnosticStack(reason.stack) : undefined })
  if (deps.processHandlers !== false) {
    // The monitor variant never changes what an uncaught exception does.
    process.on('uncaughtExceptionMonitor', onUncaught)
    process.on('unhandledRejection', onRejection)
  }
  ipcMain?.handle('invariants:settle', () => settle())
  const interval = setInterval(tick, options.tickMs)
  interval.unref?.()

  return {
    enabled: true,
    beforeTextWrite,
    afterCommit,
    violations: () => [...violations],
    settle,
    tick,
    stop: () => {
      clearInterval(interval)
      process.off('uncaughtExceptionMonitor', onUncaught)
      process.off('unhandledRejection', onRejection)
    },
  }
}
