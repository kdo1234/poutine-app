/**
 * Renderer-side routine (v1), one per vault mounted in the window
 * (src/app/useVaultBackgroundServices.ts), each with that vault's own read and save ports.
 *
 * Runs a 60-second tick while the vault is mounted. A tick does anything only in the one
 * window of this device holding the vault's routine run lease (src/domain/routineLease.ts)
 * — one runner among this device's windows; the lease is device-local, never synced — and
 * only for routines whose "Runs on" device is this one (src/domain/deviceAssignment.ts).
 * It ticks once the vault's routine starts (after the device directory loads) and on
 * wake/foreground. Each tick:
 * 1. Loads enabled routine objects through the SQLite read model.
 * 2. Decides each one by the missed-run policy (src/domain/routineDue.ts: on time, ONE
 *    catch-up of the latest missed slot, or a skipped record when the next run is soon),
 *    from its newest run record and enabledAt, and writes the model output, the failure or
 *    the skip into a new run record (`report`, create-only: the report id is the slot, so a
 *    slot that already ran is never overwritten). Nothing is stamped on the routine. A slot
 *    whose report could not be written is retried a bounded number of times with a backoff,
 *    then given up. A routine with an empty prompt is never dispatched. After a run the
 *    routine's oldest unpinned runs past the retention count are deleted (K3).
 * 3. Materializes successors for recurring tasks whose newest occurrence is
 *    done or past due (src/domain/recurringTaskMaterialization.ts). Recurring
 *    tasks have no "Runs on" device, so every device does this step: the
 *    successor's id is derived from the chain and its due date and saved
 *    create-only, so two devices create the same file and converge. The
 *    generating task's recurrenceSuccessorDate is stamped afterwards so a
 *    deleted successor stays deleted; a generating task that lapsed unfinished
 *    is archived as `skipped` in the same patch (D2: one open occurrence).
 *
 * The service is deliberately dependency-injected so it stays testable and
 * free of React: the owning runtime wires the vault's read model and write
 * coordinator, BackgroundJob publishing, and the model stack.
 */
import { createShortId } from '../domain/ids'
import { recurrencePredecessorStamp, recurringChainRootId, recurringTaskGeneration, seriesBeingDeleted, type RecurringTaskGeneration } from '../domain/recurringTaskMaterialization'
import { createRoutineRunReportRecord, routineManualRunReportId, routineRequestRunReportId, routineRunReportId } from '../domain/routineCreation'
import { routineReads } from '../domain/routineReads'
import { routineFutureBaselineToleranceMs, routineRunDecision } from '../domain/routineDue'
import { deviceAssignmentRunsHere } from '../domain/deviceAssignment'
import { modelFromResolve } from './resolveModel'
import { buildRoutinePromptText, routineRunErrorBody } from '../domain/routinePrompts'
import { queuedApprovalsReportNote } from '../domain/chatToolApproval'
import { routineNameLabel } from '../domain/liveObjectLabel'
import type { ChatMessage, ModelConfig, ObjectKind, ReportRecord, ReportStatus, ReportTrigger, RoutineRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import type { BackgroundJob } from '../domain/backgroundJob'
import { formatWeekdayName } from '../domain/dateDisplay'
import { localDateKey, nowDate } from '../domain/dateKeys'
import type { RecurringChainHead } from './readModel/recurringChains'
import { isVaultObjectExistsError } from './vaultSaveErrors'
import { estimateTokens } from './aiCore'
import type { VaultObjectPatch } from './vaultObjectPatch'
import { backoffDelayMs, mayRetry, type BackoffPolicy } from '../domain/backoff'
import { errorMessage } from '../domain/errors.ts'
import { logRuntimeError } from './logger'

type RoutineJobPublisher = (update: (jobs: BackgroundJob[]) => BackgroundJob[]) => void

type RoutineModelResponse = {
  content: string
  /** Writes an unattended sandbox run queued until 08:00 instead of making (B7). */
  queuedApprovalLabels?: readonly string[]
}

/** A run that failed after it queued writes: the error report keeps those writes' labels. */
export class QueuedApprovalsRunError extends Error {
  readonly queuedApprovalLabels: readonly string[]
  constructor(message: string, queuedApprovalLabels: readonly string[]) {
    super(message)
    this.queuedApprovalLabels = queuedApprovalLabels
    this.name = 'QueuedApprovalsRunError'
  }
}

/** A sandbox routine run that failed before its agent started: main's run recorder never saw it. */
export class RoutineAgentNotStartedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RoutineAgentNotStartedError'
  }
}

/**
 * A routine run that used a network provider while the device stayed offline past `routineOfflineWaitMs`. The run is
 * recorded as a skipped report (not an error) and the run lease is released, so another window or device can run it.
 */
export class RoutineOfflineSkipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RoutineOfflineSkipError'
  }
}

export interface RoutineServiceDeps {
  /** Claim or renew the vault's routine run lease: one runner among this device's
   *  windows (src/services/routineRunLease.ts; device-local, never synced — which device
   *  runs a routine is its "Runs on" field). false = another window runs this vault; the
   *  tick does nothing. */
  acquireRunLease: () => Promise<boolean>
  /** Give the lease back after a run skipped offline (RoutineOfflineSkipError); the next tick claims it again. */
  releaseRunLease?: () => Promise<void>
  /** This device's id — its sync identity, the id paired devices know it by
   *  (src/app/routineDevices.ts `routineLocalDeviceId`). Gates which
   *  routines this device may run — see src/domain/routineRunnerDevice.ts. */
  localDeviceId: () => string
  /** Whether the vault is still mounted where the service started: false aborts the tick
   *  (its ports refuse every write too, so nothing lands in another vault). */
  stillMounted?: () => boolean
  /** Enabled, non-archived routines hydrated from the read model. */
  loadRoutines: () => RoutineRecord[] | Promise<RoutineRecord[]>
  /** One routine as its file holds it (READ-3), on or off, for a test run; null when it is gone. */
  readRoutine: (id: string) => Promise<RoutineRecord | null>
  /** The occurrence of the routine's newest run record not after `notAfter` (its missed-run
   *  baseline with enabledAt; one from a clock that was ahead is passed over): undefined when it
   *  has none, null when that can't be told, and then the routine waits (READ-2). */
  lastRunOccurrence: (routineId: string, notAfter: Date) => string | undefined | null | Promise<string | undefined | null>
  /** Delete the routine's runs past the retention count (K3; pinned runs are kept). A failure
   *  is left for the next run. */
  pruneRuns?: (routineId: string) => Promise<void>
  /** The recurring chains due a successor today (the read model's `recurringChainHeads`,
   *  every page), or null when the read model can't answer (nothing is created then). */
  loadRecurringChainHeads: (today: string) => readonly RecurringChainHead[] | null | Promise<readonly RecurringChainHead[] | null>
  /** A task as its file holds it now (READ-3: the file decides the successor), or null when it is gone. */
  readTask: (id: string) => Promise<TaskRecord | null>
  /** Whether the task's file exists: false when it is gone, null when that can't be told (READ-2). */
  taskFilePresent: (id: string) => Promise<boolean | null>
  /** Whether the chain rooted at `rootId` already has the occurrence of `date` (a member
   *  due then, archived ones too, or a recorded generated date); null when unknown, and
   *  then nothing is created (READ-2). */
  recurringOccurrenceTaken: (rootId: string, date: string) => Promise<boolean | null>
  /** Whether this routine's report for a slot exists (the slot already ran:
   *  report ids are the slot). Guards against running a slot twice when clocks
   *  disagree; null when it can't be told, and then the slot waits (READ-2). */
  hasRunReport?: (routineId: string, reportId: string) => boolean | null | Promise<boolean | null>
  /** Persist a new object to the vault (read-model indexing follows the write).
   *  `createOnly`: fail with VaultObjectExistsError instead of writing over a file with this id. */
  saveObject: (kind: ObjectKind, object: WorkspaceObject, options?: { createOnly?: boolean }) => Promise<void>
  /** Set only these fields on the object as it is on disk now (never a
   *  read-model row written back, which would erase non-list fields); a function patch is
   *  computed from the object as that disk read holds it (vaultObjectPatch.ts). */
  patchObject: (kind: ObjectKind, id: string, patch: VaultObjectPatch) => Promise<void>
  /** Run the model stack with the given config. `routine` names the run for
   *  sandbox agents (A2: commit subject, run log, failure notification);
   *  scheduled agent runs have exactly the powers of chat runs. */
  runModel: (model: ModelConfig, messages: ChatMessage[], routine?: { routineId: string; routineName: string; writeApproval?: RoutineRecord['writeApproval']; approvedInChat?: boolean }) => Promise<RoutineModelResponse>
  /** The model a prompt routine with none pinned runs with (resolveModel, the panel's label too). */
  defaultModel: () => ModelConfig
  /** Publish BackgroundJob state so runs appear in the Jobs panel. */
  publishJobs: RoutineJobPublisher
  /** Date policy text included in every prompt (per eval prompt rules). */
  datePolicy?: () => string
  /** The run's context from the routine's Reads scopes only (src/app/routinePromptContext.ts). */
  runContext?: (routine: RoutineRecord) => Promise<RoutineRunContext>
  /** The routines with a Run on Mac now request (K4), on or off. */
  loadRunRequests?: () => Promise<RoutineRecord[]>
  /** Every tick's result, the interval's and wake's too (F7/SJ9: unattended runs are told, never dropped). */
  onTickResult?: (result: RoutineTickResult) => void
  /** A tick that couldn't read the vault ran nothing (READ-2): the interval's and the launch tick's failure is told here, never an unhandled rejection. */
  onTickError?: (error: unknown) => void
  now?: () => Date
}

/** What a run reads, by name: the workspace section and the people the read items name. */
export type RoutineRunContext = { workspaceContext?: string; peopleContext?: string }

/** The exact model input of a run started now (the routine panel's Preview) and its token estimate. */
export type RoutineInputPreview = { text: string; tokens: number }

/** A Run on Mac now request older than this is not run: the Mac was away, and the moment passed. */
const routineRunRequestMaxAgeMs = 24 * 60 * 60_000

/** How often a slot whose report could not be written is tried before it is given up. */
export const routineReportWriteAttempts = 3
/** The wait before the first retry of such a slot; it doubles with each retry. */
const routineReportRetryBackoffMs = 5 * 60_000
const routineReportRetryBackoff: BackoffPolicy = { retries: routineReportWriteAttempts - 1, baseMs: routineReportRetryBackoffMs }

/** One unattended run a tick made (F7/SJ9): what the notify owner tells the user. */
export type RoutineTickRun = {
  routineId: string
  routineName: string
  actionType: RoutineRecord['actionType']
  /** The run's report; absent when it could not be written. */
  reportId?: string
  failed: boolean
  /** The run queued writes until 08:00. It is not a failure, and it is not "finished". */
  needsApproval?: true
  /** The run failed before its agent started, so main posted nothing for it (a sandbox run's failure is otherwise main's agent-run-failed). */
  agentNotStarted?: true
  /** A later attempt to write the report of a run already told of (S29): the user hears of a run once, not once per retry. */
  retry?: true
}

export type RoutineTickResult = {
  ranRoutineIds: string[]
  failedRoutineIds: string[]
  createdReportIds: string[]
  createdTaskIds: string[]
  /** Every run this tick made, finished or failed (a skipped slot is not a run). */
  runs: RoutineTickRun[]
}

/** Outcome of a test run ("Test run" in the routine panel). */
export type RoutineRunNowOutcome =
  | { status: 'ran'; reportId: string }
  | { status: 'no-prompt' }
  | { status: 'failed' }
  | { status: 'busy' }
  | { status: 'not-runner' }
  | { status: 'not-found' }
  | { status: 'lease-held' }
  | { status: 'disabled' }

export type RoutineService = {
  tick: () => Promise<RoutineTickResult>
  /** Test-run one routine now (RD-1: on or off, due or not), trigger `test` — only on its
   *  "Runs on" device and only in the window holding the run lease. Its report has a
   *  manual-run id (routineManualRunReportId) and no slot, so it never takes a slot's report
   *  and never moves the missed-run baseline. An empty prompt is not run (`no-prompt`). */
  runNow: (routineId: string, trigger?: 'test' | 'chat') => Promise<RoutineRunNowOutcome>
  /** The exact input a run of the routine would send now (Preview, RD-10); null when it has no file. */
  previewInput: (routineId: string) => Promise<RoutineInputPreview | null>
  /** Start the tick interval; also ticks at once, so the missed-run policy applies when the
   *  vault's routine starts rather than a full interval later. */
  start: (intervalMs?: number) => void
  /** Tick now — call on system wake / app foreground (catch-up on wake). */
  wake: () => Promise<RoutineTickResult>
  stop: () => void
  isRunning: () => boolean
}

export const routineTickIntervalMs = 60_000

/** How long a routine run that needs the network waits for it before it is recorded as skipped offline (five ticks). */
export const routineOfflineWaitMs = 5 * routineTickIntervalMs

function toldRun(routine: RoutineRecord): Pick<RoutineTickRun, 'routineId' | 'routineName' | 'actionType'> {
  return { routineId: routine.id, routineName: routineNameLabel(routine, routine.id), actionType: routine.actionType }
}

/** A written run record in the tick's result; `told` when the run is one the user hears of (not a skipped slot). */
function recordWrittenRun(result: RoutineTickResult, run: Pick<RoutineTickRun, 'routineId' | 'routineName' | 'actionType'>, report: ReportRecord, told: boolean, agentNotStarted = false) {
  result.createdReportIds.push(report.id)
  const failed = report.status === 'error'
  if (failed) result.failedRoutineIds.push(run.routineId)
  if (told) result.runs.push({ ...run, reportId: report.id, failed, ...(report.status === 'needs-approval' ? { needsApproval: true as const } : {}), ...(failed && agentNotStarted ? { agentNotStarted: true as const } : {}) })
}

export function createRoutineService(deps: RoutineServiceDeps): RoutineService {
  const now = deps.now ?? (() => nowDate())
  const stillMounted = deps.stillMounted ?? (() => true)
  let timer: ReturnType<typeof setInterval> | null = null
  let ticking = false
  /** Slots whose report could not be written: how often they were tried, and when next. */
  const reportWriteFailures = new Map<string, { attempts: number; retryAt: number }>()
  /** Successor already created, stamp of recurrenceSuccessorDate not yet accepted. */
  const occurrenceTakenUntilStamped = new Set<string>()

  function occurrenceStampKey(predecessorId: string, dueDate: string) {
    return `${predecessorId}\0${dueDate}`
  }

  /**
   * Stamp the generated occurrence (and archive a lapsed unfinished predecessor as skipped, D2).
   * A rejected patch is retried once, then the occurrence stays taken until a later tick stamps it.
   */
  async function stampRecurrenceSuccessor(generation: RecurringTaskGeneration, dueDate: string): Promise<boolean> {
    const { predecessorId } = generation
    const key = occurrenceStampKey(predecessorId, dueDate)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // The skip is decided from the file as the patch reads it, never from the earlier
        // readTask: a completion (or archive) made in between stands (S27).
        await deps.patchObject('task', predecessorId, (current) => recurrencePredecessorStamp(current as TaskRecord, generation, dueDate))
        occurrenceTakenUntilStamped.delete(key)
        return true
      } catch (error) {
        logRuntimeError('vault.recurrence_stamp_failed', error)
        // The successor is already written. Retrying the stamp must not create another one.
      }
    }
    occurrenceTakenUntilStamped.add(key)
    return false
  }

  async function tick(): Promise<RoutineTickResult> {
    const result = await tickOnce()
    deps.onTickResult?.(result)
    return result
  }

  async function tickOnce(): Promise<RoutineTickResult> {
    const result: RoutineTickResult = { ranRoutineIds: [], failedRoutineIds: [], createdReportIds: [], createdTaskIds: [], runs: [] }
    if (ticking) return result
    ticking = true
    try {
      if (!stillMounted() || !await deps.acquireRunLease()) return result
      const tickNow = now()
      const localDeviceId = deps.localDeviceId()
      const runnable = (await deps.loadRoutines())
        .filter((routine) => deviceAssignmentRunsHere(routine.runsOnDeviceId, localDeviceId))
      let considered = 0
      for (const routine of runnable) {
        // An empty prompt is never dispatched (RD-2): no model call, no report.
        if (!routine.prompt.trim()) continue
        const lastRun = await deps.lastRunOccurrence(routine.id, new Date(tickNow.getTime() + routineFutureBaselineToleranceMs))
        // Unknown: the routine waits for a tick that can tell (READ-2), never a second run.
        if (lastRun === null) continue
        const decision = routineRunDecision(routine, lastRun, tickNow)
        if (!decision) continue
        considered += 1
        // Renew between runs (model calls can be long); stop if the lease was lost or the vault left.
        if (!stillMounted() || !await deps.acquireRunLease()) return result
        const reportId = routineRunReportId(routine.id, decision.occurrence)
        const failure = reportWriteFailures.get(reportId)
        // Given up on this slot (its report can't be written): the next slot runs.
        if (failure && !mayRetry(routineReportRetryBackoff, failure.attempts - 1)) continue
        if (failure && now().getTime() < failure.retryAt) continue
        const ran = deps.hasRunReport ? await deps.hasRunReport(routine.id, reportId) : false
        // Unknown: the slot waits for a tick that can tell (READ-2); a slot that ran (on a clock
        // that was ahead, or in another window or device) never runs twice.
        if (ran !== false) continue
        const run = decision.action === 'skip'
          ? { trigger: decision.trigger, occurrence: decision.occurrence, skippedReason: decision.reason }
          : { trigger: decision.trigger, occurrence: decision.occurrence }
        const outcome = await runRoutineOnce(routine, run, now(), reportId)
        if (decision.action === 'run') result.ranRoutineIds.push(routine.id)
        const told = toldRun(routine)
        if (outcome.status === 'written') {
          reportWriteFailures.delete(reportId)
          recordWrittenRun(result, told, outcome.report, decision.action === 'run', outcome.agentNotStarted)
        } else if (outcome.status === 'not-written') {
          const attempts = (failure?.attempts ?? 0) + 1
          reportWriteFailures.set(reportId, { attempts, retryAt: now().getTime() + backoffDelayMs(routineReportRetryBackoff, attempts - 1) })
          result.failedRoutineIds.push(routine.id)
          if (decision.action === 'run') result.runs.push({ ...told, failed: true, ...(attempts > 1 ? { retry: true as const } : {}) })
        }
      }
      if (considered > 0 && (!stillMounted() || !await deps.acquireRunLease())) return result
      if (!await runRequestedRuns(result, localDeviceId)) return result
      await materializeRecurringSuccessors(result)
    } finally {
      ticking = false
    }
    return result
  }

  /**
   * K4 Run on Mac now: each request this device runs is run once, trigger `phone-request`. Its
   * report id comes from the request time, written create-only, so another window or a later
   * tick that finds the report never runs it again. False when the lease was lost.
   */
  async function runRequestedRuns(result: RoutineTickResult, localDeviceId: string): Promise<boolean> {
    const requested = (await deps.loadRunRequests?.() ?? [])
      .filter((routine) => deviceAssignmentRunsHere(routine.runsOnDeviceId, localDeviceId) && routine.prompt.trim())
    for (const routine of requested) {
      const requestedAt = new Date(routine.runRequestedAt ?? '')
      const age = now().getTime() - requestedAt.getTime()
      if (!Number.isFinite(age) || age > routineRunRequestMaxAgeMs) continue
      const reportId = routineRequestRunReportId(routine.id, requestedAt)
      if (!deps.hasRunReport || await deps.hasRunReport(routine.id, reportId) !== false) continue
      if (!stillMounted() || !await deps.acquireRunLease()) return false
      const outcome = await runRoutineOnce(routine, { trigger: 'phone-request' }, now(), reportId)
      result.ranRoutineIds.push(routine.id)
      if (outcome.status === 'written') recordWrittenRun(result, toldRun(routine), outcome.report, true, outcome.agentNotStarted)
      else if (outcome.status === 'not-written') {
        result.failedRoutineIds.push(routine.id)
        result.runs.push({ ...toldRun(routine), failed: true })
      }
    }
    return true
  }

  async function materializeRecurringSuccessors(result: RoutineTickResult) {
    const today = localDateKey(now())
    for (const head of await deps.loadRecurringChainHeads(today) ?? []) {
      if (!stillMounted()) return
      try {
        // The head as its file holds it now: the index may lag a rule just cleared (READ-3).
        const task = await deps.readTask(head.headId)
        if (!task || recurringChainRootId(task) !== head.rootId) continue
        // The series is being deleted here, or its first occurrence is gone: never spawn from it.
        if (seriesBeingDeleted.has(head.rootId)) continue
        const rootPresent = head.rootId === task.id || await deps.taskFilePresent(head.rootId)
        // Null: unreadable, so skip (READ-2). False: the series was deleted (READ-3).
        if (rootPresent !== true) continue
        const generation = recurringTaskGeneration(task, head.rootId, today, now().toISOString())
        // The head's file already records generating this occurrence (deleted since, or the index lags it).
        // Null from recurringOccurrenceTaken still means skip (READ-2): only an explicit false creates.
        if (!generation?.successor.dueDate || task.recurrenceSuccessorDate === generation.successor.dueDate) continue
        const dueDate = generation.successor.dueDate
        if (occurrenceTakenUntilStamped.has(occurrenceStampKey(generation.predecessorId, dueDate))) {
          await stampRecurrenceSuccessor(generation, dueDate)
          continue
        }
        if (await deps.recurringOccurrenceTaken(head.rootId, dueDate) !== false) continue
        if (!await createSuccessor(generation)) continue
        result.createdTaskIds.push(generation.successor.id)
        // After the successor exists: remember this occurrence was generated,
        // so deleting the successor later does not recreate it.
        await stampRecurrenceSuccessor(generation, dueDate)
      } catch (error) {
        logRuntimeError('vault.recurrence_chain_failed', error)
        // One chain's failure (an unreadable file, a refused write) never stops the others; the next tick retries it.
      }
    }
  }

  /** Creates the successor (create-only). Another device that made the same occurrence first
   *  wrote the same id: that is the same task (converged), and nothing more is written. */
  async function createSuccessor(generation: RecurringTaskGeneration): Promise<boolean> {
    try {
      await deps.saveObject('task', generation.successor, { createOnly: true })
      return true
    } catch (error) {
      if (!isVaultObjectExistsError(error)) throw error
      const existing = await deps.readTask(generation.successor.id)
      if (existing?.recurrenceSourceId !== generation.rootId || existing.dueDate !== generation.successor.dueDate) throw error
      const dueDate = generation.successor.dueDate
      if (dueDate) await stampRecurrenceSuccessor(generation, dueDate)
      return false
    }
  }

  async function runNow(routineId: string, trigger: 'test' | 'chat' = 'test'): Promise<RoutineRunNowOutcome> {
    if (ticking) return { status: 'busy' }
    ticking = true
    try {
      if (!stillMounted() || !await deps.acquireRunLease()) return { status: 'lease-held' }
      // From its file, on or off (RD-1: an Off routine can always be test-run). Chat cannot run one.
      const routine = await deps.readRoutine(routineId)
      if (!routine) return { status: 'not-found' }
      if (trigger === 'chat' && routine.enabled !== true) return { status: 'disabled' }
      if (!deviceAssignmentRunsHere(routine.runsOnDeviceId, deps.localDeviceId())) return { status: 'not-runner' }
      if (!routine.prompt.trim()) return { status: 'no-prompt' }
      const startedAt = now()
      const outcome = await runRoutineOnce(routine, { trigger }, startedAt, routineManualRunReportId(routine.id, startedAt))
      return outcome.status === 'written' ? { status: 'ran', reportId: outcome.report.id } : { status: 'failed' }
    } finally {
      ticking = false
    }
  }

  async function previewInput(routineId: string): Promise<RoutineInputPreview | null> {
    const routine = await deps.readRoutine(routineId)
    if (!routine) return null
    const text = await routinePromptTextAt(routine, now())
    return { text, tokens: estimateTokens(text) }
  }

  /** The one builder of a run's model input: the run and its Preview send the same text. */
  async function routinePromptTextAt(routine: RoutineRecord, startedAt: Date): Promise<string> {
    const context = await deps.runContext?.(routine)
    return buildRoutinePromptText({
      prompt: routine.prompt,
      now: startedAt.toISOString(),
      today: localDateKey(startedAt),
      weekday: formatWeekdayName(startedAt),
      datePolicy: deps.datePolicy?.(),
      ...context,
    })
  }

  type RoutineRun = { trigger: ReportTrigger; occurrence?: Date; skippedReason?: string }

  /**
   * One run of `routine` written as report `reportId`: `written`, `already-ran` (a report
   * with this id exists: another window or device ran the slot; never overwritten) or
   * `not-written` (the write failed; the caller retries the slot a bounded number of times).
   * A skipped slot writes its record without a model call.
   */
  async function runRoutineOnce(routine: RoutineRecord, run: RoutineRun, runStartedAt: Date, reportId: string): Promise<{ status: 'written'; report: ReportRecord; agentNotStarted: boolean } | { status: 'already-ran' } | { status: 'not-written' }> {
    const jobId = `routine-run:${routine.id}:${createShortId('usage').slice(-8)}`
    const jobTitle = `Routine · ${routineNameLabel(routine, routine.id)}`
    publishJob({
      id: jobId,
      type: 'routine',
      title: jobTitle,
      phase: 'running',
      currentStep: run.skippedReason ? 'Recording a skipped run' : 'Building prompt',
      startedAt: runStartedAt.toISOString(),
      updatedAt: runStartedAt.toISOString(),
      log: [`Running routine ${routine.id} (${routine.cron}, ${run.trigger})`],
    })
    let ranModel = ''
    const record = (body: string, status: ReportStatus, approvalNote?: string) => createRoutineRunReportRecord({
      id: reportId,
      routineId: routine.id,
      routineName: routine.name,
      body,
      status,
      trigger: run.trigger,
      ...(run.occurrence ? { occurrence: run.occurrence } : {}),
      startedAt: runStartedAt,
      now: now().toISOString(),
      ...(approvalNote ? { approvalNote } : {}),
      ...(ranModel ? { model: ranModel } : {}),
      ...(run.skippedReason ? {} : { durationMs: Math.max(0, now().getTime() - runStartedAt.getTime()), reads: routineReads(routine) }),
    })
    let report: ReportRecord
    let agentNotStarted = false
    if (run.skippedReason) {
      report = record(`Skipped: ${run.skippedReason}.`, 'skipped')
    } else {
      try {
        if (routine.actionType !== 'prompt' && routine.actionType !== 'sandbox') {
          throw new Error(`Unsupported routine action type: ${String(routine.actionType)}`)
        }
        agentNotStarted = routine.actionType === 'sandbox'
        const promptText = await routinePromptTextAt(routine, runStartedAt)
        // Sandbox routines run through the same model dispatch as chat: the
        // 'agent' provider routes to the sandboxed Python sidecar (agent:start
        // IPC), whose final result becomes the report body — identical report
        // shape and error handling to prompt runs. ONE resolver, the panel's label too (RD-3).
        const model = modelFromResolve({ kind: 'routine', routine, defaultModel: deps.defaultModel() })
        ranModel = `${model.provider}/${model.model}`
        updateJob(jobId, { currentStep: `Calling ${ranModel}` })
        agentNotStarted = false
        const response = await deps.runModel(model, [{
          id: createShortId('msg'),
          role: 'user',
          content: promptText,
          createdAt: runStartedAt.toISOString(),
        }], {
          routineId: routine.id,
          routineName: routineNameLabel(routine, routine.id),
          ...(routine.writeApproval ? { writeApproval: routine.writeApproval } : {}),
          ...(run.trigger === 'chat' ? { approvedInChat: true } : {}),
        })
        const queued = response.queuedApprovalLabels ?? []
        const note = queuedApprovalsReportNote(queued)
        report = queued.length > 0
          ? record(`${response.content}${note}`, 'needs-approval', queued.join('; '))
          : record(response.content, 'ok')
      } catch (error) {
        agentNotStarted = agentNotStarted || error instanceof RoutineAgentNotStartedError
        const message = errorMessage(error)
        const queued = error instanceof QueuedApprovalsRunError ? error.queuedApprovalLabels : []
        if (error instanceof RoutineOfflineSkipError) {
          report = record(`Skipped: ${message}`, 'skipped')
          // best-effort: the lease also lapses on its own
          await deps.releaseRunLease?.().catch(() => undefined)
        } else report = record(`${routineRunErrorBody(routine.name, routine.cron, message)}${queuedApprovalsReportNote(queued)}`, 'error', queued.length > 0 ? queued.join('; ') : undefined)
      }
    }
    try {
      updateJob(jobId, { currentStep: 'Writing report' })
      // Create-only: a report with this id is this slot's run from another window or
      // device, and is never written over.
      await deps.saveObject('report', report, { createOnly: true })
    } catch (error) {
      if (isVaultObjectExistsError(error)) {
        updateJob(jobId, { phase: 'complete', currentStep: `Already ran — report ${report.id} exists` })
        return { status: 'already-ran' }
      }
      const message = errorMessage(error)
      updateJob(jobId, { phase: 'error', currentStep: `Unable to write report: ${message}` })
      return { status: 'not-written' }
    }
    updateJob(jobId, {
      phase: report.status === 'error' ? 'error' : 'complete',
      currentStep: report.status === 'error'
        ? `Failed — see report ${report.id}`
        : report.status === 'needs-approval'
          ? `Waiting for approval — report ${report.id}`
          : `Report ${report.id} written`,
      sourceTabId: `report:${report.id}`,
    })
    // Retention (K3): bookkeeping, a failure is left for the next run.
    // best-effort: retention is bookkeeping and the next run retries it
    await deps.pruneRuns?.(routine.id).catch(() => undefined)
    return { status: 'written', report, agentNotStarted }
  }

  function publishJob(job: BackgroundJob) {
    deps.publishJobs((jobs) => [...jobs.filter((item) => item.id !== job.id), job])
  }

  function updateJob(jobId: string, patch: Partial<BackgroundJob>) {
    deps.publishJobs((jobs) => jobs.map((job) => job.id === jobId
      ? { ...job, ...patch, updatedAt: nowDate().toISOString(), log: [...job.log, patch.currentStep ?? ''].filter(Boolean) }
      : job))
  }

  function start(intervalMs = routineTickIntervalMs) {
    if (timer) return
    const runTick = () => { tick().catch((error: unknown) => deps.onTickError?.(error)) }
    timer = setInterval(runTick, intervalMs)
    runTick()
  }

  function stop() {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  return { tick, runNow, previewInput, start, wake: tick, stop, isRunning: () => timer !== null }
}
