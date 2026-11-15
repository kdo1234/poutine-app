import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { createRoutineService, QueuedApprovalsRunError, RoutineAgentNotStartedError, RoutineOfflineSkipError, routineOfflineWaitMs, routineTickIntervalMs } from '../services/routineService'
import { waitUntilOnline } from '../domain/networkReachability'
import { requestSignal } from '../domain/fetchTimeout'
import { providerKeyTestUrl } from '../domain/providerApiKeys'
import { runModel } from '../services/ai'
import { nextUnattendedApprovalAt, routineWriteChoice } from '../domain/chatToolApproval'
import { queuedWriteGrantsRelativePath } from '../domain/queuedWriteGrants'
import { runSandboxAgent } from '../services/aiAgent'
import { presentQueuedApprovals } from '../services/chatToolWrite'
import { queuedGrantDueAt, registerQueuedGrantIo } from '../services/queuedWriteGrantStore'
import { readVaultTextIfPresent } from '../services/vaultFileRead'
import { armMorningApprovalDialog, restoreMorningApprovalDialogs } from './morningApprovalDialog'
import { createRoutineRunLease } from '../services/routineRunLease'
import { primeRoutineDeviceDirectory, routineLocalDeviceId } from './routineDevices'
import { loadRoutineLastRunOccurrence, loadRoutineRunsToPrune, loadRoutineRecurringChainHeads, loadRoutineRoutines, loadRoutineRunRequests, routineRecurringOccurrenceTaken } from './routineReadModel'
import { routineRunContext } from './routinePromptContext'
import { subscribeRoutineWake } from './routineWake'
import { registerRoutineRunNow } from './routineRunNow'
import { localDateKey } from './uiText'
import { tellOutcome, tellRoutineTickResult, type RoutineRunNotify } from './routineRunNotices'
import type { ChatMessage, ModelConfig, RoutineRecord, TaskRecord } from '../domain/types'
import type { OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import type { BackgroundJob } from './types'
import type { VaultBackgroundPorts } from './vaultBackgroundPorts'
import { errorMessage } from '../domain/errors.ts'
import { poutineRuntimeLogger } from '../services/logger'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { nowDate } from '../domain/dateKeys'

/** The window-wide inputs every vault's routine reads (the model choice, prompt config, the Jobs panel). */
export type RoutineAppDeps = {
  selectedModel: ModelConfig
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  setBackgroundJobs: Dispatch<SetStateAction<BackgroundJob[]>>
  /** The system-notification poster unattended runs are told through (F7/SJ9). */
  showCompletionNotification: RoutineRunNotify
}

/** What the routine of one vault knows about that vault beyond its ports. */
export type RoutineVaultContext = {
  /** The vault's current user (people context). */
  currentUserId: () => string
  /** Whether the vault is the window's main vault: the sandbox agent's tools act on that vault only. */
  isPrimary: () => boolean
}

/** A sandbox routine of a vault that is not the window's main vault: refused, never run against the main vault. */
export const sandboxRoutineNeedsMainVaultMessage = 'Sandbox routines run only in a window where their vault is the main vault: the agent\'s tools act on that window\'s main vault.'

/**
 * Starts the renderer-side routine of one mounted vault (useVaultBackgroundServices): a
 * 60s tick plus one at launch and on wake/foreground, reading and writing only through
 * `ports` (that vault's read model and write coordinator, captured at start). Returns the
 * stop function. Loaded on demand, so the routine service, its model runner and briefing
 * context stay out of the startup chunk.
 */
export function startRoutineRuntime(ports: VaultBackgroundPorts, vault: RoutineVaultContext, appRef: MutableRefObject<RoutineAppDeps>): () => void {
  const lease = createRoutineRunLease(ports.root, { vaultId: ports.vaultId })
  // The run's abort signal: stopping the runtime ends a run that waits for the network.
  const runAbort = new AbortController()
  const today = () => localDateKey()
  registerQueuedGrantIo(ports.root, {
    read: () => readVaultTextIfPresent(joinVaultPath(ports.root, queuedWriteGrantsRelativePath)),
    write: (text) => ports.writeVaultText(queuedWriteGrantsRelativePath, text),
  })
  // A quit drops the in-memory gate. The file still lists the writes, and the report is not rewritten.
  void restoreMorningApprovalDialogs(ports.root, (group) => {
    tellOutcome({ kind: 'approvals-waiting', run: group, labels: group.labels }, appRef.current.showCompletionNotification)
  })
  const service = createRoutineService({
    acquireRunLease: () => lease.acquire(),
    releaseRunLease: () => lease.release(),
    localDeviceId: () => routineLocalDeviceId(),
    stillMounted: ports.isMounted,
    loadRoutines: () => loadRoutineRoutines(ports.reader),
    loadRunRequests: () => loadRoutineRunRequests(ports.reader),
    readRoutine: async (id) => (await ports.readObject('routine', id)) as RoutineRecord | null,
    lastRunOccurrence: (routineId, notAfter) => loadRoutineLastRunOccurrence(ports.reader, routineId, notAfter),
    pruneRuns: async (routineId) => {
      // A link saved a moment ago must be in the index before it can spare a run (READ-2).
      if (ports.indexCaughtUp && !(await ports.indexCaughtUp())) return
      // No undo entry: pruned runs must not push real deletes out of the 20 (git history holds them).
      for (const reportId of await loadRoutineRunsToPrune(ports.reader, routineId) ?? []) await ports.deleteObject('report', reportId)
    },
    loadRecurringChainHeads: (day) => loadRoutineRecurringChainHeads(ports.reader, day),
    readTask: async (id) => (await ports.readObject('task', id)) as TaskRecord | null,
    taskFilePresent: (id) => ports.objectFilePresence('task', id),
    recurringOccurrenceTaken: (rootId, date) => routineRecurringOccurrenceTaken(ports.reader, rootId, date),
    // The report file decides whether the slot ran (READ-3); unreadable is unknown (READ-2).
    hasRunReport: (_routineId, reportId) => ports.objectFilePresence('report', reportId),
    saveObject: (kind, object, options) => ports.saveObject(kind, object, options),
    patchObject: (kind, id, patch) => ports.patchObject(kind, id, patch),
    runModel: async (model: ModelConfig, messages: ChatMessage[], routine) => {
      if (model.provider === 'agent' && !vault.isPrimary()) throw new RoutineAgentNotStartedError(sandboxRoutineNeedsMainVaultMessage)
      // Sandbox routines run the same agent as chat (same tools and powers),
      // named by the routine: trigger "schedule" in its commit and run log.
      if (model.provider !== 'agent') {
        await waitForRoutineNetwork(model, runAbort.signal)
        const response = await runModel(model, messages)
        return { content: response.content }
      }
      const queuedLabels: string[] = []
      return sandboxRoutineModelResult(queuedLabels, () => runSandboxAgent(messages, {
        trigger: 'schedule',
        ...(routine ? {
          routineId: routine.routineId,
          agentName: routine.routineName,
          writeChoice: routineWriteChoice(routine.writeApproval),
          ...(routine.approvedInChat ? { approvedInChat: true } : {}),
          vaultRoot: ports.root,
          onApprovalsExpired: (labels: string[]) => tellOutcome({ kind: 'approvals-expired', root: ports.root, run: routine, labels }, appRef.current.showCompletionNotification),
          onApprovalsQueued: (labels, runId) => {
            queuedLabels.push(...labels)
            const dueAt = queuedGrantDueAt(ports.root, runId) ?? nextUnattendedApprovalAt(nowDate())
            armMorningApprovalDialog(`${ports.root}\u0000${runId}`, dueAt, () => {
              tellOutcome({ kind: 'approvals-waiting', run: routine, labels: [...labels] }, appRef.current.showCompletionNotification)
              presentQueuedApprovals(runId)
            })
          },
        } : {}),
      }))
    },
    defaultModel: () => appRef.current.selectedModel,
    publishJobs: (update) => appRef.current.setBackgroundJobs(update),
    datePolicy: () => appRef.current.officialTaskExtractorConfig.datePolicy,
    // What the routine reads, from this vault, never the window's main vault.
    runContext: (routine) => routineRunContext(ports.reader, routine, today()),
    onTickError: reportTickError,
    onTickResult: (result) => tellRoutineTickResult(ports.root, result, appRef.current.showCompletionNotification, vault.isPrimary()),
  })
  // A tick that couldn't read the vault ran nothing (READ-2); the next one is scheduled.
  function reportTickError(error: unknown) {
    poutineRuntimeLogger.warn('routine.tick_failed', { error: errorMessage(error) })
  }
  // This device's id is its sync identity (what paired devices call it), so
  // load it before the first (launch catch-up) tick.
  let disposed = false
  // best-effort: the device directory is preloaded and the runtime still starts
  void primeRoutineDeviceDirectory().catch(() => undefined).finally(() => {
    if (!disposed) service.start(routineTickIntervalMs)
  })
  const unsubscribeWake = subscribeRoutineWake(() => { service.wake().catch(reportTickError) })
  const unregisterRunNow = registerRoutineRunNow(ports.root, service)
  return () => {
    disposed = true
    runAbort.abort()
    // An unshown 08:00 dialog stays armed. Cancelling it here dropped the dialog on unmount.
    unregisterRunNow()
    unsubscribeWake()
    service.stop()
    void lease.release()
  }
}

/**
 * Before a routine's model call: a provider that reaches an internet host waits for the network (`waitUntilOnline`) for at
 * most `routineOfflineWaitMs`, then throws RoutineOfflineSkipError. A local or on-device provider (Ollama, MLX, a
 * `baseUrl` on this device or LAN) never waits. `signal` ends the wait with its AbortError.
 */
export async function waitForRoutineNetwork(model: ModelConfig, signal: AbortSignal, waitMs: number = routineOfflineWaitMs): Promise<void> {
  const url = providerKeyTestUrl(model.provider, model.baseUrl ?? null)
  if (!url) return
  try {
    await waitUntilOnline({ url, signal: requestSignal(waitMs, signal) })
  } catch (error) {
    if (signal.aborted) throw error
    throw new RoutineOfflineSkipError(`the device was offline for ${Math.round(waitMs / 60_000)} minutes, so ${model.provider} could not be reached.`)
  }
}

/** The model result a sandbox routine records. A failure after writes were queued is an error report that keeps those labels. */
export async function sandboxRoutineModelResult(
  queuedLabels: readonly string[],
  run: () => Promise<{ content: string }>,
): Promise<{ content: string; queuedApprovalLabels: readonly string[] }> {
  try {
    const response = await run()
    return { content: response.content, queuedApprovalLabels: queuedLabels }
  } catch (error) {
    if (queuedLabels.length === 0) throw error
    throw new QueuedApprovalsRunError(errorMessage(error), [...queuedLabels])
  }
}
