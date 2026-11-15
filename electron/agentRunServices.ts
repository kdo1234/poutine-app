/**
 * Electron-main wiring for sandboxed-agent runs as vault changes
 * (docs/sandboxed-agents-design.md D6): the run recorder's commit + log
 * dependencies and the run-log / revert IPC. main.ts supplies its git queue,
 * repo write lock and window plumbing; the logic lives in
 * electron/agentRunRecorder.ts and electron/agentRunGit.ts.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCode } from '../src/domain/errors'
import { appendLineSync, ensureParentInsideVault, removePathIfPresent, writeFileAtomic } from './atomicWrite'
import { logElectronError, poutineElectronLogger } from './logger'
import { assertPathInsideVaultHasNoSymlink } from './vaultPathTrust'
import { trimAgentRunLog } from './vaultLogRetention'
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { agentRunLogRelativePath, parseAgentRunLog, type AgentRunLogEntry } from '../src/domain/agentRunLog'
import { redactSecrets } from '../src/services/logRedaction'
import type { AgentRunRevertResult } from '../src/platform/agentPlatformTypes'
import { commitAgentRunPaths, fileBlobNow, revertAgentRunCommit, type AgentRunRecord, type GitRunner } from './agentRunGit'
import { removeAbandonedGitLocks } from './gitIndexLockRecovery'
import type { RepoWriteLockHold } from './repoWriteLock'
import { agentRunHoldFileText, agentRunHoldRelativePath, parseAgentRunHoldFile, type AgentRunHoldEntry } from './agentRunHold'
import { createAgentRunRecorder, type AgentRunRecorder } from './agentRunRecorder'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

/** The slice of the write queue's job context a run job uses (electron/vaultWriteQueue.ts). */
type AgentRunQueueJob = {
  wrote(path: string, event?: 'change' | 'unlink', source?: 'restore'): void
}

export type AgentRunServicesDeps = {
  runGit: GitRunner
  /** The cross-process .git write lock shared with the LAN sync helper. */
  withRepoWriteLock: <T>(root: string, fn: (hold: RepoWriteLockHold) => Promise<T>) => Promise<T>
  ensureGitRepo: (root: string) => Promise<void>
  /** Commit the vault's pending autocommits now. */
  flushPending: (root: string) => Promise<void>
  /**
   * Runs `fn` as one job of the vault's write queue: after every write and commit before it,
   * before later ones (STORE-9). `wrote` reports a file the job changed itself, so every
   * window reindexes it (the queue's `run` job, R3).
   */
  queueVaultOperation: <T>(root: string, fn: (job: AgentRunQueueJob) => Promise<T>) => Promise<T>
  identity: () => { name: string; email: string }
  /** SEC-1: a trusted vault root the IPC event's window mounted (main: `assertSenderVaultRoot`). */
  assertSenderVaultRoot: (event: unknown, root: unknown) => Promise<string>
  broadcastRunLogged: (root: string, entry: AgentRunLogEntry) => void
  notifyFailure: (root: string, entry: AgentRunLogEntry) => void
  now?: () => number
  monotonicNow?: () => number
}

/** Structural slice of Electron's powerMonitor. */
export type AgentRunPowerEvents = {
  on(event: 'suspend' | 'resume', listener: () => void): unknown
  removeListener(event: 'suspend' | 'resume', listener: () => void): unknown
}

export const abandonedAgentRunError = 'Poutine quit before this agent run finished (it was closed, crashed or was killed). The files it had written so far were kept.'

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

/**
 * The run-log entry as stored (PV7): what Settings shows and what a revert reads (run id, commit,
 * files) are kept; credentials a prompt, answer, error or tool input quoted are scrubbed.
 */
function redactedAgentRunLogEntry(entry: AgentRunLogEntry): AgentRunLogEntry {
  const redacted = { ...entry, prompt: redactSecrets(entry.prompt), toolCalls: entry.toolCalls.map((call) => ({ ...call, input: redactSecrets(call.input) })) }
  for (const key of ['result', 'error', 'commitError'] as const) {
    const value = entry[key]
    if (value !== undefined) redacted[key] = redactSecrets(value)
  }
  return redacted
}

/**
 * Appends one run-log line, redacted, to an owner-only file (it quotes prompts and answers), then
 * keeps the log to its newest 2,000 runs (PV7). A symlink at `.poutine` or at the jsonl file is
 * not followed.
 */
export async function appendAgentRunLog(root: string, entry: AgentRunLogEntry): Promise<void> {
  await assertPathInsideVaultHasNoSymlink(root, agentRunLogRelativePath)
  ensureParentInsideVault(root, agentRunLogRelativePath)
  // Every byte or an error, on a fresh line after a torn one (SD6).
  appendLineSync(join(root, agentRunLogRelativePath), `${JSON.stringify(redactedAgentRunLogEntry(entry))}\n`, 0o600)
  await trimAgentRunLog(root)
}

export function createAgentRunServices(deps: AgentRunServicesDeps) {
  const now = deps.now ?? Date.now
  // Set by the quit's handoff: from then on every hold write is the vault's unfinished runs.
  let handedOff = false
  // The sync helper reads the hold under the same cross-process lock, so a
  // sync either finished before the hold or sees it and defers.
  const writeHold = (root: string, held: AgentRunHoldEntry[]) => deps.withRepoWriteLock(root, async () => {
    if (!existsSync(join(root, '.git'))) return
    const path = join(root, agentRunHoldRelativePath)
    // After the handoff, read under the lock: a publish that waited for it (a run the
    // quit's deadline cut off finishing now) never drops a run the next launch must log.
    const runs = handedOff ? recorder.unfinishedHolds().get(root) ?? [] : held
    if (runs.length === 0) {
      await removePathIfPresent(path)
      return
    }
    await writeFileAtomic(path, agentRunHoldFileText(runs), { mode: 0o644 })
  })
  const recorder: AgentRunRecorder = createAgentRunRecorder({
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.monotonicNow ? { monotonicNow: deps.monotonicNow } : {}),
    flushPending: deps.flushPending,
    setHold: writeHold,
    headRevision: async (root) => {
      const head = await deps.runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])
      return head.code === 0 ? head.stdout.trim() : null
    },
    commitRun: (root, claims, message) => deps.queueVaultOperation(root, () => deps.withRepoWriteLock(root, async (hold) => {
      await deps.ensureGitRepo(root)
      // Under the repo write lock: a ref or index lock a killed writer left, and no process holds, is abandoned.
      await removeAbandonedGitLocks(root, hold)
      return commitAgentRunPaths({ runGit: deps.runGit, root, claims, message, identity: deps.identity() })
    })),
    appendLog: (root, entry) => appendAgentRunLog(root, entry),
    published: deps.broadcastRunLogged,
    notifyFailure: deps.notifyFailure,
  })

  async function readRunLog(root: string, limit?: number): Promise<AgentRunLogEntry[]> {
    const path = join(root, agentRunLogRelativePath)
    if (!existsSync(path)) return []
    return parseAgentRunLog(await readFile(path, 'utf8'), limit, (lineNumber) => {
      poutineElectronLogger.warn('agent_run_log.line_skipped', { path: agentRunLogRelativePath, lineNumber })
    })
  }

  /** Every run this device committed, from its whole run log: the only runs a revert may touch (FR85). */
  async function recordedRuns(root: string): Promise<AgentRunRecord[]> {
    return (await readRunLog(root, Number.POSITIVE_INFINITY))
      .flatMap((entry) => (entry.commit ? [{ runId: entry.runId, revision: entry.commit.revision, files: entry.files }] : []))
  }

  async function revertRun(root: string, revision: string, options: { dryRun?: boolean } = {}): Promise<AgentRunRevertResult> {
    if (!existsSync(join(root, '.git'))) return { ok: false, code: 'git', reason: 'This vault does not have git history yet.' }
    const runs = await recordedRuns(root)
    // Uncommitted user edits get their own commits first; the conflict check
    // then compares the run's files with what is on disk.
    await deps.flushPending(root)
    return deps.queueVaultOperation(root, async (job) => {
      const result = await deps.withRepoWriteLock(root, async () => {
        const probe = await revertAgentRunCommit({ runGit: deps.runGit, root, revision, identity: deps.identity(), recordedRuns: runs, dryRun: true })
        if (probe.ok && probe.files.some((path) => recorder.holds(root, path))) {
          return { ok: false as const, code: 'busy' as const, reason: 'An agent run is writing these files right now. Try again when it finishes.' }
        }
        if (!probe.ok || options.dryRun) return probe
        return revertAgentRunCommit({ runGit: deps.runGit, root, revision, identity: deps.identity(), recordedRuns: runs })
      })
      // Every window reindexes what the revert changed (a queue change, STORE-9).
      if (result.ok && !options.dryRun) for (const path of result.files) job.wrote(path, existsSync(join(root, path)) ? 'change' : 'unlink', 'restore')
      return result
    })
  }

  function registerIpc(ipc: IpcLike) {
    ipc.handle('agent:run-log', async (event, root) => readRunLog(await deps.assertSenderVaultRoot(event, root)))
    ipc.handle('agent:revert-run', async (event, root, revision, options) =>
      revertRun(await deps.assertSenderVaultRoot(event, root), typeof revision === 'string' ? revision : '', { dryRun: (options as { dryRun?: unknown } | undefined)?.dryRun === true }))
  }

  /**
   * The quit's `agent-run-handoff` step, after the shutdown stopped and finished every run it
   * could (sandboxAgentHost.quitRuns) and the queued vault writes landed: each run still
   * unfinished is written to its vault's hold with its abort reason, so the next launch's
   * recovery logs it once (recoverAbandonedRuns). A run holding files keeps sync held until
   * then; its files stay on disk. Each write holds the vault's repo write lock, as every hold
   * write does, so the sync helper reads the hold before it or after it, never half way; and
   * every hold write after it (a cut-off run that finishes later) keeps the unfinished runs.
   */
  async function handOffRunsOnQuit(): Promise<void> {
    handedOff = true
    await Promise.all([...recorder.unfinishedHolds().keys()].map((root) => writeHold(root, []).catch((error: unknown) => {
      logElectronError('agent_run.quit_handoff_failed', error)
    })))
  }

  /** The run commit of `runId` already in history (a kill after the commit, before the release). */
  async function findRunCommit(root: string, runId: string): Promise<string | null> {
    const log = await deps.runGit(root, ['log', '--format=%H %s', '-n', '200', '--fixed-strings', `--grep=run ${runId} `])
    if (log.code !== 0) return null
    for (const line of markdownTextLines(log.stdout)) {
      const [revision = '', ...subject] = line.split(' ')
      if (parseAgentRunCommitSubject(subject.join(' '))?.runId === runId) return revision
    }
    return null
  }

  /**
   * A run whose process died without releasing its hold (a kill -9, a crash, a
   * power loss) — nothing on quit ran — left `.git/poutine-agent-run-hold.json`
   * behind, so the LAN helper refused to sync the vault for up to 35 minutes and
   * the run never appeared in the run log. When a vault is opened (main owns it:
   * no other instance can hold a live run in it), every run in the hold that this
   * process does not own is abandoned: its hold entry goes, it is logged once as
   * an error (with its commit if it had landed), and the files it wrote stay on
   * disk for the next snapshot commit. Returns the abandoned run ids.
   */
  async function recoverAbandonedRuns(root: string): Promise<string[]> {
    const holdPath = join(root, agentRunHoldRelativePath)
    if (!existsSync(holdPath)) return []
    const live = recorder.liveRunIds()
    const abandoned = await deps.withRepoWriteLock(root, async () => {
      let entries: AgentRunHoldEntry[]
      try {
        entries = parseAgentRunHoldFile(await readFile(holdPath, 'utf8'))
      } catch (error) {
        if (errnoCode(error) !== 'ENOENT') logElectronError('agent_run.hold_unreadable', error)
        return []
      }
      const kept = entries.filter((entry) => live.has(entry.runId))
      if (kept.length === 0) {
        await removePathIfPresent(holdPath)
      } else if (kept.length !== entries.length) {
        await writeFileAtomic(holdPath, agentRunHoldFileText(kept), { mode: 0o644 })
      }
      return entries.filter((entry) => !live.has(entry.runId))
    })
    if (abandoned.length === 0) return []
    const logged = new Set((await readRunLog(root).catch((error: unknown) => {
      if (errnoCode(error) !== 'ENOENT') logElectronError('agent_run.log_unreadable', error)
      return []
    })).map((entry) => entry.runId))
    for (const run of abandoned) {
      if (logged.has(run.runId)) continue
      const revision = await findRunCommit(root, run.runId)
      const finishedAt = new Date(now()).toISOString()
      const startedAt = run.startedAt ?? finishedAt
      const entry: AgentRunLogEntry = {
        runId: run.runId,
        agentName: run.agentName ?? 'Poutine Agent',
        trigger: run.trigger ?? 'chat',
        ...(run.routineId ? { routineId: run.routineId } : {}),
        prompt: '',
        startedAt,
        finishedAt,
        durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) || 0,
        // A run the quit could not finish says why it stopped; one a crash or kill left has no reason.
        status: run.abortReason ? 'aborted' : 'error',
        error: run.abortReason ?? abandonedAgentRunError,
        models: [],
        toolCalls: [],
        files: [],
        ...(revision ? { commit: { revision, shortRevision: revision.slice(0, 7) } } : {}),
      }
      await appendAgentRunLog(root, entry)
      deps.broadcastRunLogged(root, entry)
    }
    return abandoned.map((run) => run.runId)
  }

  /**
   * Sleep during a run: the hold timer and the sandboxed run stop while the Mac
   * sleeps, the wall clock the helper compares expiries with does not. Keep every
   * held run held through sleep, and give it its remaining time from the wake.
   */
  function wirePowerEvents(monitor: AgentRunPowerEvents): () => void {
    const onSuspend = () => { void recorder.suspended() }
    const onResume = () => { void recorder.resumed() }
    monitor.on('suspend', onSuspend)
    monitor.on('resume', onResume)
    return () => {
      monitor.removeListener('suspend', onSuspend)
      monitor.removeListener('resume', onResume)
    }
  }

  /**
   * Every change a vault write-queue job made, called inside the job (main's queue emitChange),
   * with the run id the job's write was tagged with: a running agent's own write records the blob
   * the job left (FR87). The file is read only for a job of that run.
   */
  function queueChanged(root: string, path: string, event: 'change' | 'unlink', origin: number | string | null, agentRunId?: string) {
    recorder.queueWrote(root, path, origin, agentRunId, () => (event === 'unlink' ? null : fileBlobNow(deps.runGit, root, path)))
  }

  return { recorder, queueChanged, readRunLog, revertRun, registerIpc, handOffRunsOnQuit, recoverAbandonedRuns, wirePowerEvents }
}
