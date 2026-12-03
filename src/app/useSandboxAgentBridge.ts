import { storeCapturedImage } from './captureSourceActions'
import { sameVaultRoot } from '../domain/vaultEventRouting'
import { useInsertionEffect, useEffect, useRef } from 'react'
import { logRuntimeError } from '../services/logger'
import { pageTextReader } from './chatAttachmentResolver'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { runModelToolTurn } from '../services/ai'
import { codingAgentRunChat, setSandboxAgentVaultRoot } from '../services/agentRunContext'
import type { SandboxBridgeHandler, SandboxBridgeQueryTools } from '../services/sandboxBridge'
import type { SandboxRunModelParams } from '../services/sandboxAgentProtocol'
import { platformApi, platformCapability } from '../platform/platformApi'
import { saveObjectRequest, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest, throwIfMutationFailed } from './objectMutationCoordinator'
import { runCodingAgentChatTool, type CodingAgentQueryTools } from '../services/codingAgentTools'
import { queuedWriteFailedNotice } from '../domain/appNotices'
import { presentChatToolApproval, registerQueuedWriteFailureNotice } from '../platform/chatToolApprovalHost'
import { publishAppNotice } from './appNoticeStore'
import { chatToolApprovalContextFor, ensureWriteApproval, registerChatToolApprovalPrompt, registerChatToolVault, releaseWriteApproval, releaseWriteApprovalsForRun } from '../services/chatToolWrite'
import type { ModelConfig, SourceRecord, ObjectKind, WorkspaceObject } from '../domain/types'
import { errorMessageOr, followAbort } from '../domain/errors'
import { lazyModule } from '../domain/lazyModule'
import { isReadModelUnavailableError, type ReadModelReader } from '../services/readModel/client/types'
import type { ObjectRepository } from '../services/objectRepository'
import type { ChatToolDeleteCheck, ChatToolSaveOptions } from '../services/chatToolWrite'
import { checkDelete, type DeleteGatePorts } from './deleteGate'
import type { RunDeleteSet } from './deleteOperationRunner'
import { objectDisplayTitle } from '../domain/objectTitles'
import type { VaultWriteAttribution } from '../services/vaultWritePrecondition'
import { readChatSourceFile, readChatSourcePages, readChatSourceText } from './orchestrators/chatSourceStore'
import { sourceLockedMessage, chatOwnerLock } from './chatSourceLock'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { runRoutineNow } from './routineRunNow'
import { routineLocalDeviceId } from './routineDevices'
import { routineRunNowMessage } from './routinePanelModel'

export interface UseSandboxAgentBridgeDeps {
  enabled: boolean
  /** The open vault (attachment assets are written under it). */
  vaultPath: string
  queryTools: SandboxBridgeQueryTools
  /** The loaded vault objects: read first, as the newest in-app copy of an object. */
  loadedObjects: () => readonly WorkspaceObject[]
  /** Every other object is read from its file by id (whole-vault reads, every kind). */
  objectRepository: Pick<ObjectRepository, 'getObjectResult'>
  /** The vault's read model (search_vault / list_objects); unavailable until its index is loaded. */
  readModel: ReadModelReader
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  /** Deletes go through the batch mutation path (it carries the previous object for rollback). */
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  /** The ports of the one delete check (`checkDelete`). */
  deleteGatePorts: () => DeleteGatePorts
  /** The one delete operation. */
  runDeleteSet: RunDeleteSet
  selectedModel: ModelConfig
  availableModels: readonly ModelConfig[]
}

/**
 * Serves the sandboxed agent's bridge calls in the renderer. The Python
 * sidecar talks to the Electron main process over its fd-3 socket; main
 * routes each call here (agent:bridge-request) because the SQLite read model,
 * schema validation, and the provider clients live in the renderer. One
 * handler per run id keeps the write quota per run.
 *
 * run_model is ONE native-tool model turn (runModelToolTurn): the model's tool
 * calls go back to the sidecar, whose pydantic-ai loop is the only agent loop
 * (so sidecar-only tools such as run_python work, and every provider gets
 * tools). Each call has an AbortController tied to its run: main's
 * agent:bridge-cancel (one call, or the whole run when it ends) and the run's
 * exit event abort in-flight model calls so an ended run stops spending tokens.
 *
 * A2: every write first claims its vault-relative paths with main
 * (agentClaimPaths) so the run's writes become ONE commit; when the run's
 * process exits, the run is finished with main (agentFinishRun: commit + run
 * log) once its in-flight writes have settled. run_model answers carry the
 * `provider/model` that served them, for the run log.
 */
// The bridge handler (tool dispatch, validation, write quotas) loads with the first
// agent request, not at startup. A rejected load is dropped so the next request tries again.
const loadSandboxBridge = lazyModule(() => import('../services/sandboxBridge'))

type RunState = {
  handler: Promise<SandboxBridgeHandler>
  controller: AbortController
  calls: Map<number, AbortController>
}

export function useSandboxAgentBridge(deps: UseSandboxAgentBridgeDeps) {
  const depsRef = useRef(deps)
  useInsertionEffect(() => { depsRef.current = deps })

  /** The agent's delete is one delete operation (one undo entry); the link check already ran in the tool. */
  const deleteThroughOperation = async (kind: ObjectKind, id: string, object: WorkspaceObject, attribution?: VaultWriteAttribution) => {
    const title = objectDisplayTitle(kind, object)
    const deleted = await depsRef.current.runDeleteSet(title, [{ kind, id, title }], attribution?.agentRunId ? { agentRunId: attribution.agentRunId } : {})
    if (!deleted) throw new Error('Unable to delete.')
  }
  const chatLock = async (chatId: string) => {
    const deviceName = await chatOwnerLock(depsRef.current.vaultPath, chatId)
    return deviceName === null ? null : sourceLockedMessage(deviceName)
  }
  const deleteCheck: ChatToolDeleteCheck = (target, label) => checkDelete(depsRef.current.deleteGatePorts(), [target], label)

  useEffect(() => {
    if (!deps.enabled) return undefined
    setSandboxAgentVaultRoot(deps.vaultPath)
    return () => setSandboxAgentVaultRoot(null)
  }, [deps.enabled, deps.vaultPath])

  // Chat tools and the one write dialog. Registered even when the platform
  // bridge is absent so in-app tools can write through the same gate.
  useEffect(() => {
    registerChatToolApprovalPrompt(presentChatToolApproval)
    registerQueuedWriteFailureNotice((title, failure) => {
      publishAppNotice(queuedWriteFailedNotice(title, failure))
    })
    registerChatToolVault({
      readSourceFile: (ref) => readChatSourceFile(depsRef.current.vaultPath, ref),
      readSourceText: (sourceId) => readChatSourceText(depsRef.current.vaultPath, sourceId),
      readSourcePages: (sourceId) => readChatSourcePages(depsRef.current.vaultPath, sourceId),
      recognizeImageText: pageTextReader(platformCapability('localInference')?.recognizePage),
      loadObject: async (id) => {
        const { sandboxObjectLookup } = await loadSandboxBridge()
        const load = sandboxObjectLookup(
          () => depsRef.current.loadedObjects(),
          { getObjectResult: (kind, objectId) => depsRef.current.objectRepository.getObjectResult(kind, objectId) },
        )
        return load(id)
      },
      saveObject: async (kind, object, options) => {
        throwIfFailed(await depsRef.current.saveObjectMutation({
          ...saveObjectRequest(kind, object, options?.previous, 'orchestrator'),
          ...(options?.createOnly ? { createOnly: true } : {}),
          ...(options?.fromDisk ? { fromDisk: options.fromDisk } : {}),
          ...(options?.agentRunId ? { agentRunId: options.agentRunId } : {}),
        }))
      },
      deleteObject: async (kind, id, previous, attribution) => {
        let loaded = previous
        if (!loaded) {
          const { sandboxObjectLookup } = await loadSandboxBridge()
          const load = sandboxObjectLookup(
            () => depsRef.current.loadedObjects(),
            { getObjectResult: (objectKind, objectId) => depsRef.current.objectRepository.getObjectResult(objectKind, objectId) },
          )
          loaded = await load(id)
        }
        if (!loaded) throw new Error('Object not found.')
        await deleteThroughOperation(kind, id, loaded, attribution)
      },
      searchVault: (query, options) => unavailableAsNull(depsRef.current.readModel.query('globalSearchRows', { query, options })),
      listRows: async (input) => {
        const result = await unavailableAsNull(depsRef.current.readModel.query('listRows', { input }))
        if (!result) return null
        return {
          rows: result.rows,
          totalCount: result.totalCount,
          ...(result.error ? { error: result.error } : {}),
          ...(result.loading ? { loading: true } : {}),
        }
      },
      deleteCheck,
      chatLock,
      // run_routine: the vault's runner, behind its device gate (it never runs where the routine does not).
      localDeviceId: routineLocalDeviceId,
      runRoutine: async (routineId) => {
        const outcome = await runRoutineNow(depsRef.current.vaultPath, routineId, 'chat')
        return { status: outcome.status, ...(outcome.status === 'ran' ? { reportId: outcome.reportId } : {}), message: routineRunNowMessage(outcome) }
      },
    })
    return () => {
      registerChatToolApprovalPrompt(null)
      registerQueuedWriteFailureNotice(null)
      registerChatToolVault(null)
    }
  }, [])

  // Chat tools for Claude Code, Copilot, and Codex. Not gated on the sandbox
  // agent: those providers can be selected while the Python bridge is off.
  useEffect(() => {
    const api = platformApi()
    const unsubscribers: Array<() => void> = []
    const codingAgentAbort = new Map<string, AbortController>()
    const codingAgentSignal = (requestId: string) => {
      let controller = codingAgentAbort.get(requestId)
      if (!controller) {
        controller = new AbortController()
        codingAgentAbort.set(requestId, controller)
      }
      return controller.signal
    }
    const endCodingAgent = (requestId: string) => {
      const controller = codingAgentAbort.get(requestId) ?? new AbortController()
      codingAgentAbort.set(requestId, controller)
      if (!controller.signal.aborted) controller.abort()
      releaseWriteApprovalsForRun(requestId)
    }
    if (api?.onCodingAgentEvent) {
      unsubscribers.push(api.onCodingAgentEvent((event) => {
        if (event.kind === 'exit') endCodingAgent(event.requestId)
      }))
    }
    // One controller per open approval: main aborts it when the agent gave up on the call, which
    // resolves the dialog as Deny and closes it, so a late Approve cannot write.
    const approvalCalls = new Map<string, AbortController>()
    if (api?.onCodingAgentApproveWriteCancel) {
      unsubscribers.push(api.onCodingAgentApproveWriteCancel((cancel) => approvalCalls.get(cancel.callId)?.abort()))
    }
    if (api?.onCodingAgentApproveWrite && api.codingAgentApproveWriteResult) {
      unsubscribers.push(api.onCodingAgentApproveWrite((request) => {
        void (async () => {
          const call = new AbortController()
          approvalCalls.set(request.callId, call)
          try {
            const context = await chatToolApprovalContextFor(request.name, request.input)
            const signal = AbortSignal.any([codingAgentSignal(request.requestId), call.signal])
            if (signal.aborted) throw new Error('The tool was cancelled.')
            const approvalId = await ensureWriteApproval(request.name, request.input, context, request.requestId, signal, {
              source: 'agent',
              runId: request.requestId,
              ...(request.agent ? { agentLabel: request.agent } : {}),
              ...(codingAgentRunChat(request.requestId) ? { chatId: codingAgentRunChat(request.requestId) } : {}),
            })
            if (signal.aborted) throw new Error('The tool was cancelled.')
            const result = await api.codingAgentApproveWriteResult?.({
              requestId: request.requestId,
              callId: request.callId,
              approvalId: approvalId ?? '',
            })
            if (approvalId && result?.ok === false) releaseWriteApproval(approvalId)
          } catch (error) {
            await api.codingAgentApproveWriteResult?.({
              requestId: request.requestId,
              callId: request.callId,
              error: errorMessageOr(error, 'The write was not approved.'),
            })
          } finally {
            approvalCalls.delete(request.callId)
          }
        })()
      }))
    }
    if (!api?.onCodingAgentTool || !api.codingAgentToolResult) return () => { for (const unsubscribe of unsubscribers) unsubscribe() }
    const unsubscribe = api.onCodingAgentTool((request) => {
      void (async () => {
        const signal = codingAgentSignal(request.requestId)
        try {
          if (signal.aborted) throw new Error('The tool was cancelled.')
          const boundRoot = typeof request.vaultRoot === 'string' ? request.vaultRoot : ''
          // By folder, not spelling: Windows writes one vault as C:\\Vault and C:/Vault.
          if (boundRoot && !sameVaultRoot(boundRoot, depsRef.current.vaultPath)) throw new Error('This coding-agent run is bound to a different vault.')
          const output = await runCodingAgentChatTool(depsRef.current.queryTools as CodingAgentQueryTools, request.name, request.input, request.approvalId, signal)
          if (signal.aborted) throw new Error('The tool was cancelled.')
          await api.codingAgentToolResult?.({ requestId: request.requestId, callId: request.callId, ok: true, output })
        } catch (error) {
          await api.codingAgentToolResult?.({
            requestId: request.requestId,
            callId: request.callId,
            ok: false,
            error: errorMessageOr(error, 'The tool failed.'),
          })
        }
      })()
    })
    unsubscribers.push(unsubscribe)
    return () => { for (const stop of unsubscribers) stop() }
  }, [])

  useEffect(() => {
    const api = platformApi()
    if (!deps.enabled || !api?.onAgentBridgeRequest || !api.agentBridgeRespond) return undefined
    const runs = new Map<string, RunState>()
    const endedRuns = new Set<string>()
    // In-flight bridge calls per run, kept past endRun so finishing waits for writes.
    const inFlight = new Map<string, Set<Promise<unknown>>>()

    async function makeHandler(requestId: string): Promise<SandboxBridgeHandler> {
      const { createSandboxBridgeHandler, resolveSandboxProxyModel, sandboxObjectLookup } = await loadSandboxBridge()
      const loadObject = sandboxObjectLookup(() => depsRef.current.loadedObjects(), { getObjectResult: (kind, id) => depsRef.current.objectRepository.getObjectResult(kind, id) })
      return createSandboxBridgeHandler({
        // FR87: every write this run's bridge makes is tagged with the run id, so main takes it
        // (and only it) for the agent's own write.
        agentRunId: requestId,
        queryTools: () => depsRef.current.queryTools,
        loadObject,
        // An unavailable read model answers null. executeChatTool returns { ok: false } for that.
        searchVault: (query, options) => unavailableAsNull(depsRef.current.readModel.query('globalSearchRows', { query, options })),
        listObjects: async ({ kind, search, limit, offset, filters, sort }) => {
          const result = await unavailableAsNull(depsRef.current.readModel.query('listRows', {
            input: { kind, ...(search ? { search } : {}), page: { limit, offset }, filters, ...(sort?.length ? { sort } : {}) } as never,
          }))
          if (!result) return null
          return {
            rows: result.rows,
            totalCount: result.totalCount,
            ...(result.error ? { error: result.error } : {}),
            ...(result.loading ? { loading: true } : {}),
          }
        },
        deleteCheck,
        chatLock,
        // Every write goes through the app's save boundary (compare-before-write,
        // unknown-field preservation, create-if-absent for creates).
        saveObject: async (kind: ObjectKind, object: WorkspaceObject, options?: ChatToolSaveOptions) => {
          throwIfFailed(await depsRef.current.saveObjectMutation({
            ...saveObjectRequest(kind, object, options?.previous, 'orchestrator'),
            ...(options?.createOnly ? { createOnly: true } : {}),
            ...(options?.fromDisk ? { fromDisk: options.fromDisk } : {}),
            ...(options?.agentRunId ? { agentRunId: options.agentRunId } : {}),
          }))
        },
        deleteObject: async (kind: ObjectKind, id: string, previous: WorkspaceObject, attribution?: VaultWriteAttribution) => {
          await deleteThroughOperation(kind, id, previous, attribution)
        },
        storeSource: (source, assetRelativePath, bytes, attribution) => storeSandboxSource(depsRef.current, source, assetRelativePath, bytes, attribution ?? {}),
        storeImageSource: (planned, bytes, attribution) => storeCapturedImage(depsRef.current.vaultPath, planned, bytes, attribution),
        claimPaths: async (paths: string[]) => {
          if (!api?.agentClaimPaths) return
          const claim = await api.agentClaimPaths({ requestId, paths })
          if (!claim.ok) throw new Error('The agent run has ended.')
        },
        runModel: async (params: SandboxRunModelParams, signal?: AbortSignal) => {
          const model = resolveSandboxProxyModel(params.model, depsRef.current.selectedModel, depsRef.current.availableModels)
          const result = await runModelToolTurn(model, { messages: params.messages, tools: params.tools ?? [] }, signal)
          return { ...result, model: `${model.provider}/${model.model}` }
        },
      })
    }

    function endRun(requestId: string) {
      endedRuns.add(requestId)
      const run = runs.get(requestId)
      run?.controller.abort()
      runs.delete(requestId)
    }

    function runFor(requestId: string): RunState | null {
      if (endedRuns.has(requestId)) return null
      let run = runs.get(requestId)
      if (!run) {
        run = { handler: makeHandler(requestId), controller: new AbortController(), calls: new Map() }
        runs.set(requestId, run)
      }
      return run
    }

    const unsubscribeRequests = api.onAgentBridgeRequest((request) => {
      const pending = (async () => {
        const run = runFor(request.requestId)
        const call = new AbortController()
        const followed = run ? followAbort(run.controller.signal, () => call.abort()) : null
        run?.calls.set(request.callId, call)
        try {
          if (!run) throw new Error('The agent run has ended.')
          const result = await (await run.handler).handle(request.method, request.params, call.signal)
          void api.agentBridgeRespond?.({ requestId: request.requestId, callId: request.callId, ok: true, result: result ?? null })
        } catch (error) {
          void api.agentBridgeRespond?.({
            requestId: request.requestId,
            callId: request.callId,
            ok: false,
            error: {
              message: errorMessageOr(error, 'Bridge request failed.'),
              ...(error instanceof Error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
                ? { code: (error as { code: string }).code }
                : {}),
            },
          })
        } finally {
          run?.calls.delete(request.callId)
          followed?.stop()
        }
      })()
      const calls = inFlight.get(request.requestId) ?? new Set<Promise<unknown>>()
      inFlight.set(request.requestId, calls)
      calls.add(pending)
      void pending.finally(() => calls.delete(pending))
    })
    const unsubscribeCancels = api.onAgentBridgeCancel?.((event) => {
      if (typeof event.callId === 'number') runs.get(event.requestId)?.calls.get(event.callId)?.abort()
      else endRun(event.requestId)
    })
    // Release per-run state (write quota counters) and stop model calls when a run ends.
    const unsubscribeEvents = api.onAgentEvent?.((event) => {
      if (event.kind !== 'exit') return
      endRun(event.requestId)
      // Commit + log the run once the writes it started have landed.
      const calls = [...(inFlight.get(event.requestId) ?? [])]
      inFlight.delete(event.requestId)
      void (async () => {
        try {
          await Promise.allSettled(calls)
          return await api.agentFinishRun?.(event.requestId)
        } catch {
          // best-effort: the agent run has already exited, so finishing it must not throw into the bridge
        }
      })()
    })
    return () => {
      unsubscribeRequests()
      unsubscribeCancels?.()
      unsubscribeEvents?.()
      for (const run of runs.values()) run.controller.abort()
      runs.clear()
    }
  }, [deps.enabled])
}

async function unavailableAsNull<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer
  } catch (error) {
    if (isReadModelUnavailableError(error)) return null
    throw error
  }
}

function throwIfFailed(report: ObjectMutationReport) {
  throwIfMutationFailed(report)
}

/** Asset bytes first, then the metadata create-if-absent; a failed metadata
 *  save removes the asset again (the capture save's order, STORE-2). */
async function storeSandboxSource(deps: UseSandboxAgentBridgeDeps, source: SourceRecord, assetRelativePath: string, bytes: Uint8Array, attribution: VaultWriteAttribution) {
  const agentRunId = attribution.agentRunId
  // The asset write and its cleanup are write-coordinator jobs (STORE-9), tagged as the run's own (FR87).
  const coordinator = vaultWriteCoordinatorFor(deps.vaultPath)
  const assetPath = joinVaultPath(deps.vaultPath, assetRelativePath)
  await coordinator.writeVaultFile(deps.vaultPath, assetPath, bytes, attribution)
  try {
    throwIfFailed(await deps.saveObjectMutation({ ...saveObjectRequest('source', source, undefined, 'orchestrator'), createOnly: true, ...(agentRunId ? { agentRunId } : {}) }))
  } catch (error) {
    await coordinator.deleteVaultFile(deps.vaultPath, assetPath, attribution).catch((cleanupError) => logRuntimeError('sandbox_agent.asset_cleanup_failed', cleanupError))
    throw error
  }
}
