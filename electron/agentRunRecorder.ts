/**
 * Main-process owner of sandboxed-agent RUNS as vault changes
 * (docs/sandboxed-agents-design.md D6): every run's writes become ONE commit
 * named with agent, run id and trigger, and every run gets a run-log entry.
 *
 * - begin(): a run starts (electron/sandboxAgentHost.ts) with its vault root,
 *   trigger (chat / schedule), agent name and prompt.
 * - claim(): before each vault write, the renderer bridge claims the
 *   vault-relative paths it will touch. Pending autocommits for the vault are
 *   flushed first (a user edit that predates the claim keeps its own commit)
 *   and HEAD is recorded as the path's base (what revert restores); from then
 *   on main's autocommit skips held paths (holds()). The run's bridge tags its
 *   own writes with the run id through the save boundary (VaultWriteAttribution):
 *   a write-queue job carrying this run's id, from the run's window, to a claimed
 *   path is the agent's, and queueWrote() records the blob that job left, read
 *   inside the job, so a user edit (never tagged) is never taken for the agent's,
 *   whenever it lands. The blobs go in the run commit, so a revert refuses a file
 *   the user edited while the run held it, inside a claimed folder too (FR87). A run's first claim also
 *   puts it in the vault's sync hold (electron/agentRunHold.ts), so the sync
 *   helper commits and merges nothing until the run's commit has landed —
 *   every run stays ONE commit. The hold expires after maxHoldMs; at that
 *   point the run is committed as it is (and logged as such) and released.
 * - line()/model(): stream-json events and run_model answers feed the log
 *   (tool calls, final answer, models used).
 * - exited() + finish(): when the run's process exits the renderer finishes
 *   the run once its in-flight writes settled (agent:finish-run); a grace
 *   timer finishes it anyway if the window never reports back. finish()
 *   commits the held paths (partial writes of a failed run included, so they
 *   can be reverted), appends the log entry, and notifies when an unattended
 *   (scheduled) run failed. It is idempotent.
 */
import { sameVaultRoot } from '../src/domain/vaultEventRouting'
import { agentRunCommitMessage, type AgentRunClaim, type AgentRunTrigger, type AgentRunWrites } from '../src/domain/agentRunCommit'
import {
  agentRunLogMaxToolCalls,
  agentRunLogPromptChars,
  agentRunLogResultChars,
  agentRunLogToolInputChars,
  truncateForAgentRunLog,
  type AgentRunLogEntry,
} from '../src/domain/agentRunLog'
import { normalizeAgentRunPath, type AgentRunCommitResult } from './agentRunGit'
import type { AgentRunHoldEntry } from './agentRunHold'
import { logElectronError } from './logger'
import type { AgentClaimPathsResult } from '../src/platform/agentPlatformTypes'
import { isRecord } from '../src/domain/unknownText'
import { decodeJsonOrThrow } from '../src/domain/jsonDecode'

export type { AgentRunLogEntry } from '../src/domain/agentRunLog'

export type AgentRunStartMeta = {
  runId: string
  vaultRoot?: string
  trigger: AgentRunTrigger
  agentName: string
  routineId?: string
  prompt: string
  /** The window (write-queue origin) that runs it: only its queue jobs can be the agent's writes. */
  origin?: number | string
}

export type AgentRunRecorderDeps = {
  now?: () => number
  /** Commit pending autocommits of the vault before a run holds paths. */
  flushPending?: (root: string) => Promise<void>
  /** The vault's HEAD commit (null before the first commit): a claimed path's base. */
  headRevision?: (root: string) => Promise<string | null>
  /** Commit exactly these paths as the run's one commit (serialized with autocommits). */
  commitRun: (root: string, claims: AgentRunClaim[], message: string) => Promise<AgentRunCommitResult>
  appendLog: (root: string, entry: AgentRunLogEntry) => Promise<void>
  /** A scheduled (unattended) run failed. */
  notifyFailure?: (root: string, entry: AgentRunLogEntry) => void
  /** A run was logged (windows refresh their run log). */
  published?: (root: string, entry: AgentRunLogEntry) => void
  /** How long after exit to finish a run the renderer never finished. */
  finishGraceMs?: number
  /** Replace the vault's sync-hold runs (written under the repo write lock). */
  setHold?: (root: string, runs: AgentRunHoldEntry[]) => Promise<void>
  /** Longest a run may hold sync (default: 30 min wall-time limit + 5 min). */
  maxHoldMs?: number
  /** A clock that stops while the Mac sleeps, like the hold timer (default performance.now). */
  monotonicNow?: () => number
}

type RunState = AgentRunStartMeta & {
  startedAt: number
  /** Claimed path → its base revision. */
  paths: Map<string, string | null>
  /** File → the blob the agent's own last write left (null: it deleted it), from the write job.
   *  Hashed as git hashes the file (attribute filters applied), so it can still be pending. */
  written: Map<string, Promise<string | null | undefined>>
  models: string[]
  toolCalls: AgentRunLogEntry['toolCalls']
  result?: string
  resultIsError?: boolean
  exit?: { code: number | null; error?: string }
  aborted: boolean
  /** Why the run was aborted when no user stopped it (the log entry's error), e.g. its window closed. */
  abortReason?: string
  /** The run's commit landed (or was attempted): it no longer holds sync. */
  released: boolean
  finished: Promise<AgentRunLogEntry | null> | null
  graceTimer: ReturnType<typeof setTimeout> | null
  /** Set once the run's first claim put it in the vault's sync hold. */
  hold: { expiresAt: string; startedMono: number; timer: ReturnType<typeof setTimeout> } | null
  holdTimedOut: boolean
}

export type ClaimResult = AgentClaimPathsResult

const defaultFinishGraceMs = 30_000
const defaultMaxHoldMs = 35 * 60_000
/**
 * While the Mac sleeps the published expiry is pushed this far out: the hold timer
 * (like the sandboxed run itself) stops during sleep but the wall clock the helper
 * compares against does not, so a hold would otherwise look expired on wake and the
 * wake sync would commit the run's files halfway through the run.
 */
const agentRunSleepHoldCushionMs = 12 * 60 * 60_000

/** The run's recorded blobs once each hash has settled; a file that could not be read is left out. */
async function settledWrites(written: ReadonlyMap<string, Promise<string | null | undefined>>): Promise<AgentRunWrites> {
  const settled = new Map<string, string | null>()
  for (const [path, blob] of written) {
    const value = await blob
    if (value !== undefined) settled.set(path, value)
  }
  return settled
}

export function createAgentRunRecorder(deps: AgentRunRecorderDeps) {
  const now = deps.now ?? Date.now
  const monotonicNow = deps.monotonicNow ?? (() => performance.now())
  const maxHoldMs = deps.maxHoldMs ?? defaultMaxHoldMs
  const runs = new Map<string, RunState>()
  let sleeping = false

  /** Wall-clock expiry for what is left of the run's hold (the timer's view). */
  function holdExpiry(startedMono: number) {
    const remaining = Math.max(0, maxHoldMs - (monotonicNow() - startedMono))
    return new Date(now() + remaining + (sleeping ? agentRunSleepHoldCushionMs : 0)).toISOString()
  }

  function begin(meta: AgentRunStartMeta) {
    runs.set(meta.runId, {
      ...meta,
      prompt: truncateForAgentRunLog(meta.prompt, agentRunLogPromptChars),
      startedAt: now(),
      paths: new Map(),
      written: new Map(),
      models: [],
      toolCalls: [],
      aborted: false,
      released: false,
      finished: null,
      graceTimer: null,
      hold: null,
      holdTimedOut: false,
    })
  }

  function line(runId: string, text: string) {
    const run = runs.get(runId)
    if (!run || run.finished) return
    let event: Record<string, unknown>
    try {
      event = decodeJsonOrThrow(text, isRecord)
    } catch {
      // best-effort: a stream line that is not a record is skipped
      return
    }
    if (event.type === 'assistant') {
      const content = (event.message as { content?: unknown } | undefined)?.content
      for (const block of Array.isArray(content) ? content : []) {
        if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'tool_use') continue
        if (run.toolCalls.length >= agentRunLogMaxToolCalls) break
        const { name, input } = block as { name?: unknown; input?: unknown }
        run.toolCalls.push({
          name: typeof name === 'string' ? name : 'tool',
          input: truncateForAgentRunLog(JSON.stringify(input ?? {}), agentRunLogToolInputChars),
        })
      }
    } else if (event.type === 'result') {
      run.result = truncateForAgentRunLog(typeof event.result === 'string' ? event.result : '', agentRunLogResultChars)
      run.resultIsError = event.is_error === true
    }
  }

  function model(runId: string, label: string) {
    const run = runs.get(runId)
    if (run && !run.finished && label && !run.models.includes(label)) run.models.push(label)
  }

  async function claim(runId: string, paths: readonly unknown[]): Promise<ClaimResult> {
    const run = runs.get(runId)
    if (!run || run.finished || run.exit) return { ok: false, reason: 'run-ended' }
    if (!run.vaultRoot) throw new Error('The agent run has no vault.')
    const normalized: string[] = []
    for (const path of Array.isArray(paths) ? paths : []) {
      const value = typeof path === 'string' ? normalizeAgentRunPath(path) : null
      if (!value) throw new Error(`Invalid vault path: ${String(path)}`)
      normalized.push(value)
    }
    const fresh = normalized.filter((path) => !run.paths.has(path))
    if (fresh.length === 0) return { ok: true }
    if (!run.hold) {
      const startedMono = monotonicNow()
      run.hold = {
        expiresAt: holdExpiry(startedMono),
        startedMono,
        timer: setTimeout(() => {
          run.holdTimedOut = true
          void finish(run.runId)
        }, maxHoldMs),
      }
      await publishHold(run.vaultRoot)
    }
    await deps.flushPending?.(run.vaultRoot)
    const base = (await deps.headRevision?.(run.vaultRoot).catch((error: unknown) => {
      logElectronError('agent_run.head_unreadable', error)
      return null
    })) ?? null
    for (const path of fresh) if (!run.paths.has(path)) run.paths.set(path, base)
    return { ok: true }
  }

  /**
   * A write-queue job changed vault file `path` (called inside the job, so `blobNow` reads what
   * that job left). A job tagged with a run's id (`agentRunId`, set only by that run's bridge),
   * from the run's window, to a path the run claimed (or a file under a claimed folder) is the
   * agent's own write: its blob is recorded, the last one per file (FR87). Anything else (an
   * untagged job, another window, another run's id, an unclaimed path) is not.
   */
  function queueWrote(
    root: string, relativePath: string, origin: number | string | null, agentRunId: string | undefined,
    blobNow: () => string | null | undefined | Promise<string | null | undefined>,
  ) {
    const run = agentRunId ? runs.get(agentRunId) : undefined
    const path = normalizeAgentRunPath(relativePath)
    if (!run || !path || !sameVaultRoot(run.vaultRoot ?? '', root) || run.finished || run.origin === undefined || run.origin !== origin) return
    if (![...run.paths.keys()].some((claimed) => path === claimed || path.startsWith(`${claimed}/`))) return
    run.written.set(path, Promise.resolve(blobNow()).catch((error: unknown) => {
      logElectronError('agent_run.written_blob_failed', error, { path })
      return undefined
    }))
  }

  function holdEntry(run: RunState, expiresAt: string): AgentRunHoldEntry {
    return {
      runId: run.runId,
      expiresAt,
      agentName: run.agentName,
      trigger: run.trigger,
      ...(run.routineId ? { routineId: run.routineId } : {}),
      startedAt: new Date(run.startedAt).toISOString(),
      ...(run.aborted && run.abortReason ? { abortReason: run.abortReason } : {}),
    }
  }

  /** The vault's hold = its runs that claimed files and have not committed yet. */
  async function publishHold(root: string) {
    const held = [...runs.values()]
      .filter((run) => sameVaultRoot(run.vaultRoot ?? '', root) && run.hold && !run.released)
      .map((run) => holdEntry(run, run.hold?.expiresAt ?? ''))
    await deps.setHold?.(root, held).catch((error) => logElectronError('agent_run.hold_publish_failed', error))
  }

  /** Re-publish every held run's expiry (after sleep starts or ends). */
  async function republishHolds() {
    const roots = new Set<string>()
    for (const run of runs.values()) {
      if (!run.hold || run.released || !run.vaultRoot) continue
      run.hold.expiresAt = holdExpiry(run.hold.startedMono)
      roots.add(run.vaultRoot)
    }
    await Promise.all([...roots].map((root) => publishHold(root)))
  }

  /** The Mac is going to sleep: keep every held run held through it. */
  function suspended(): Promise<void> {
    sleeping = true
    return republishHolds()
  }

  /** The Mac woke: the hold has what its timer has left, from now. */
  function resumed(): Promise<void> {
    sleeping = false
    return republishHolds()
  }

  /** Runs this process still owns (a hold entry for any other run is abandoned). */
  function liveRunIds(): Set<string> {
    return new Set(runs.keys())
  }

  function holds(root: string, relativePath: string): boolean {
    const path = normalizeAgentRunPath(relativePath)
    if (!path) return false
    // Held until the run's commit is done (finalize), so an autocommit
    // triggered while finishing cannot take the run's files.
    for (const run of runs.values()) {
      if (!sameVaultRoot(run.vaultRoot ?? '', root)) continue
      for (const held of run.paths.keys()) {
        if (path === held || path.startsWith(`${held}/`)) return true
      }
    }
    return false
  }

  function aborted(runId: string, reason?: string) {
    const run = runs.get(runId)
    // The first abort says why: a window that closes after its user stopped the run adds no reason.
    if (!run || run.aborted) return
    run.aborted = true
    if (reason) run.abortReason = reason
  }

  /** The run's child did not stop when aborted and was killed: that is why it ended, whatever reason came first. */
  function didNotStop(runId: string, reason: string) {
    const run = runs.get(runId)
    if (!run) return
    run.aborted = true
    run.abortReason = reason
  }

  function exited(runId: string, exit: { code: number | null; error?: string }) {
    const run = runs.get(runId)
    if (!run || run.exit) return
    run.exit = exit
    run.graceTimer = setTimeout(() => { void finish(runId) }, deps.finishGraceMs ?? defaultFinishGraceMs)
  }

  function finish(runId: string): Promise<AgentRunLogEntry | null> {
    const run = runs.get(runId)
    if (!run) return Promise.resolve(null)
    run.finished ??= finalize(run).finally(() => {
      runs.delete(runId)
    })
    if (run.graceTimer) {
      clearTimeout(run.graceTimer)
      run.graceTimer = null
    }
    if (run.hold) clearTimeout(run.hold.timer)
    return run.finished
  }

  async function finalize(run: RunState): Promise<AgentRunLogEntry | null> {
    const root = run.vaultRoot
    if (!root) return null
    const finishedAt = now()
    const status: AgentRunLogEntry['status'] = run.aborted
      ? 'aborted'
      : run.holdTimedOut || run.resultIsError || (run.exit && (run.exit.code !== 0 || run.exit.error)) || !run.exit
        ? 'error'
        : 'ok'
    const error = status === 'error'
      ? (run.holdTimedOut
        ? `The run was still writing after ${Math.round(maxHoldMs / 60_000)} min, so its changes so far were committed as it was and sync resumed; later writes of this run were refused.`
        : (run.resultIsError && run.result) || run.exit?.error || (run.exit ? `The agent exited with code ${run.exit.code ?? 'unknown'}.` : 'The agent run did not finish.'))
      : status === 'aborted' ? run.abortReason : undefined
    const entry: AgentRunLogEntry = {
      runId: run.runId,
      agentName: run.agentName,
      trigger: run.trigger,
      ...(run.routineId ? { routineId: run.routineId } : {}),
      prompt: run.prompt,
      startedAt: new Date(run.startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: Math.max(0, finishedAt - run.startedAt),
      status,
      ...(error ? { error } : {}),
      ...(run.result && !run.resultIsError ? { result: run.result } : {}),
      models: run.models,
      toolCalls: run.toolCalls,
      files: [],
      ...(run.holdTimedOut ? { holdTimedOut: true } : {}),
    }
    if (run.paths.size > 0) {
      const claims = [...run.paths]
        .map(([path, base]) => ({ path, base }))
        .sort((left, right) => left.path.localeCompare(right.path))
      const writes: AgentRunWrites = await settledWrites(run.written)
      const message = agentRunCommitMessage({ agentName: run.agentName, runId: run.runId, trigger: run.trigger, ...(run.routineId ? { routineId: run.routineId } : {}) }, claims, writes)
      let commit: AgentRunCommitResult
      try {
        commit = await deps.commitRun(root, claims, message)
      } catch (_caught) {
        commit = { ok: false, reason: 'commit-failed' }
      }
      if (commit.ok) {
        entry.files = commit.files
        if (commit.revision) entry.commit = { revision: commit.revision, shortRevision: commit.revision.slice(0, 7) }
      } else {
        entry.commitError = commit.reason
      }
    }
    // Logged before the hold is released: a kill in between leaves the run in the
    // hold, and the recovery on the next launch sees it is logged already — so a
    // run is logged exactly once whatever point a kill hits.
    await deps.appendLog(root, entry).catch((error) => logElectronError('agent_run.log_append_failed', error))
    // The run's commit has landed (or failed and is logged): release its sync hold.
    run.released = true
    if (run.hold) await publishHold(root)
    deps.published?.(root, entry)
    if (entry.trigger === 'schedule' && entry.status === 'error') deps.notifyFailure?.(root, entry)
    return entry
  }

  /**
   * On quit, the runs that have not committed and logged yet, per vault, for the next launch's
   * recovery (agentRunServices.recoverAbandonedRuns), which logs each once with its abort reason.
   * A run that holds files keeps its expiry, so sync stays held until that recovery; one that
   * claimed nothing is listed as already expired, so it never holds sync.
   */
  function unfinishedHolds(): Map<string, AgentRunHoldEntry[]> {
    const byRoot = new Map<string, AgentRunHoldEntry[]>()
    for (const run of runs.values()) {
      if (!run.vaultRoot || run.released) continue
      const entries = byRoot.get(run.vaultRoot) ?? []
      entries.push(holdEntry(run, run.hold?.expiresAt ?? new Date(now()).toISOString()))
      byRoot.set(run.vaultRoot, entries)
    }
    return byRoot
  }

  return { begin, line, model, claim, queueWrote, holds, aborted, didNotStop, exited, finish, unfinishedHolds, suspended, resumed, liveRunIds }
}

export type AgentRunRecorder = ReturnType<typeof createAgentRunRecorder>
