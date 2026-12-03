/**
 * Coding-agent runs for Claude Code, GitHub Copilot, and OpenAI Codex
 * (`coding-agent:start` / `coding-agent:abort` in electron/codingAgentIpc.ts).
 *
 * - A run's cwd is the vault of the chat that asked, and only a vault the
 *   asking window has mounted (`resolveRunRoot`, SEC-1).
 * - Runs are keyed by window and request id. Events go to the window that
 *   started the run. A window's runs stop when it closes, and every run
 *   stops when the app quits.
 * - The prompt is a field of the SDK call. It is not placed in argv.
 * - Each run gets its own loopback MCP server. Tool calls are answered by
 *   the owning window. Claude Code is wrapped in the macOS sandbox before
 *   the SDK spawn hook runs. On Linux, Claude Code is wrapped in bubblewrap.
 *   Copilot and Codex are not.
 * - Every run gets exactly "MCP servers for Poutine runs" from app
 *   settings; a list that does not parse refuses the run (SEC-10). Poutine
 *   starts each added server and forwards it at its own endpoint of the
 *   run's MCP server, with the approval dialog at tools/call unless the
 *   server is trusted (electron/addedMcpServers.ts). An added command
 *   server runs in main's process tree, outside the Claude Code sandbox, for
 *   every agent (SEC-10 Known gaps).
 */
import { randomUUID } from 'node:crypto'
import { codingAgentChatToolCatalog } from '../src/domain/codingAgentToolCatalog'
import { codingAgentRunChoice } from '../src/domain/codingAgentModels'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import { startCodingAgentMcpServer, type CodingAgentMcpServer } from './codingAgentMcp'
import { startAddedMcpServers, type AddedServerAuthLookup, type StartedAddedMcpServers } from './addedMcpServers'
import {
  codingAgentHostFromPlatform,
  codingAgentLabel,
  codingAgentReadiness,
  type CodingAgentId,
} from '../src/domain/codingAgentHarness'
import type { CodingAgentDriveInput, CodingAgentSandbox } from './codingAgentDrive'
import {
  parseCodingAgentProvider,
} from './codingAgentPolicy'
import { errorMessageOr } from '../src/domain/errors.ts'
import type { AgentAbortResult, AgentCallAnswerResult, CodingAgentEvent } from '../src/platform/agentPlatformTypes'
import { sendIpcEvent, type WithoutRequestId } from './ipcEvents'
import { hostPlatform } from './platform/host'
import { linuxClaudeSandbox } from './platform/linux/claudeSandbox'
import { linuxBubblewrapReady } from './platform/linux/confine'

const notPending: AgentCallAnswerResult = { ok: false, reason: 'not-pending' }

/** A window's answer to a tool call or approval; the channel row's validator already refused any other shape. */
function answerRecord<T extends { callId: string }>(body: unknown): T {
  if (!body || typeof body !== 'object' || typeof (body as { callId?: unknown }).callId !== 'string') throw new Error('A tool answer names no call.')
  return body as T
}

/** The call is still waiting, for this window, in this run. An answer that names no run is refused (SEC-1). */
function isPendingFor(pending: { senderId: number; requestId: string } | undefined, senderId: number, requestId: unknown): pending is { senderId: number; requestId: string } {
  return pending !== undefined && pending.senderId === senderId && requestId === pending.requestId
}

/** The part of a WebContents a run uses (tests pass a fake). */
export type CodingAgentRunSender = {
  id: number
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
  once(event: 'destroyed', listener: () => void): unknown
}

export type CodingAgentDrive = (input: CodingAgentDriveInput) => Promise<void>

export type CodingAgentRunsDeps = {
  /** The child's environment for one run: allowlisted, with the system proxy and company CAs filled in (electron/corporateNetwork.ts). */
  env: (provider: CodingAgentId) => Record<string, string> | Promise<Record<string, string>>
  /** Main's HTTP client for the added address MCP servers (electron/fetchOnlySession.ts). */
  fetch: (url: string, init: RequestInit) => Promise<Response>
  /** The trusted vault root for `root` when the window `senderId` has it mounted, else null. */
  resolveRunRoot: (senderId: number, root: unknown) => Promise<string | null>
  /** Claude Code on the Mac. Starts the localhost proxy and scratch dir. `wrap` is synchronous. */
  openClaudeSandbox?: (env: Record<string, string>) => Promise<CodingAgentSandbox>
  /** Claude Code on Linux. Absent asks whether `/usr/bin/bwrap` exists. */
  bubblewrapExists?: () => boolean
  drive: CodingAgentDrive
  platform?: NodeJS.Platform
  /** "MCP servers for Poutine runs" from app settings. Absent means the default list. */
  runMcpServers?: () => { ok: true; servers: RunMcpServer[] } | { ok: false; reason: string }
  /** Asks the user in the window `senderId` before a tool of an added, untrusted MCP server runs. Absent refuses those tools. */
  approveTool?: (senderId: number, agent: string, request: { server: string; tool: string; args: Record<string, unknown> }) => Promise<boolean>
  /** The saved headers or sign-in of an added address server (electron/runMcpServerCredentials.ts). Absent sends none. */
  addedServerAuth?: AddedServerAuthLookup
  /** Tool IPC wait. Production uses 30 seconds. */
  toolTimeoutMs?: number
  /** True when Settings allows query_browser_history on the tool list. */
  browserHistoryConsent?: () => boolean
  /** Pinned SDK CLI present. Absent means present, so a test that does not stub it still starts. */
  agentInstalled?: (provider: CodingAgentId) => boolean
  /** False only when the agent is known to be signed out (electron/codingAgentSignIn.ts). Unknown never blocks. */
  agentSignedIn?: (provider: CodingAgentId) => boolean | null | Promise<boolean | null>
}

export type CodingAgentStartRequest = {
  requestId?: unknown
  prompt?: unknown
  vaultRoot?: unknown
  provider?: unknown
  model?: unknown
  effort?: unknown
}

const TOOL_TIMEOUT_MS = 30_000

type PendingTool = {
  senderId: number
  requestId: string
  resolve: (output: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** Matches one window's answer to one write call. The grant and its timeout live in ChatToolApprovalGate, not here. */
type PendingApproval = {
  senderId: number
  requestId: string
  resolve: (output: string) => void
  reject: (error: Error) => void
}

type LiveRun = {
  senderId: number
  requestId: string
  controller: AbortController
  closeResources?: () => Promise<void>
  notifyAbort?: () => void
}

export function createCodingAgentRuns(deps: CodingAgentRunsDeps) {
  const runs = new Map<string, LiveRun>()
  const endedKeys = new Set<string>()
  const tools = new Map<string, PendingTool>()
  const approvals = new Map<string, PendingApproval>()
  const watchedSenders = new Set<number>()
  const key = (senderId: number, requestId: string) => `${senderId}\u0000${requestId}`
  const toolTimeoutMs = deps.toolTimeoutMs ?? TOOL_TIMEOUT_MS

  function dropRun(runKey: string) {
    if (runs.delete(runKey)) endedKeys.add(runKey)
  }

  /** A run that was never started (the approval harness) still accepts calls.
   *  A run that has ended, or whose abort signal has fired, does not. */
  function runAcceptsCalls(senderId: number, requestId: string): boolean {
    const runKey = key(senderId, requestId)
    const run = runs.get(runKey)
    if (run) return !run.controller.signal.aborted
    return !endedKeys.has(runKey)
  }

  function rejectTools(requestId: string, message: string) {
    for (const [callId, pending] of [...tools]) {
      if (pending.requestId !== requestId) continue
      tools.delete(callId)
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
  }

  function rejectApprovals(requestId: string) {
    for (const [callId, pending] of [...approvals]) {
      if (pending.requestId !== requestId) continue
      approvals.delete(callId)
      pending.resolve('')
    }
  }

  function stop(runKey: string) {
    const run = runs.get(runKey)
    if (!run) return false
    dropRun(runKey)
    run.controller.abort()
    rejectTools(run.requestId, 'The tool was cancelled.')
    rejectApprovals(run.requestId)
    run.notifyAbort?.()
    void run.closeResources?.()
    return true
  }

  function settleApprovalsForSender(senderId: number) {
    for (const [callId, pending] of [...approvals]) {
      if (pending.senderId !== senderId) continue
      approvals.delete(callId)
      pending.resolve('')
    }
  }

  /** A destroyed renderer settles every approval it still holds, including one that was never a live run. */
  function watchSender(sender: CodingAgentRunSender) {
    if (watchedSenders.has(sender.id)) return
    watchedSenders.add(sender.id)
    sender.once('destroyed', () => {
      watchedSenders.delete(sender.id)
      killForSender(sender.id)
      settleApprovalsForSender(sender.id)
    })
  }

  function killForSender(senderId: number) {
    for (const [runKey, run] of [...runs]) if (run.senderId === senderId) stop(runKey)
  }

  async function start(sender: CodingAgentRunSender, request: CodingAgentStartRequest | null | undefined): Promise<{ ok: true }> {
    const provider = parseCodingAgentProvider(request?.provider)
    if (!provider) throw new Error('Unknown coding agent.')
    const label = codingAgentLabel(provider)
    const requestId = typeof request?.requestId === 'string' ? request.requestId : ''
    if (!requestId) throw new Error(`Invalid ${label} request.`)
    const prompt = typeof request?.prompt === 'string' ? request.prompt : ''
    if (!prompt.trim()) throw new Error(`The ${label} prompt is empty.`)
    const host = codingAgentHostFromPlatform(deps.platform ?? hostPlatform())
    const seatbeltRequired = provider === 'claude-code' && host === 'mac'
    const bubblewrapRequired = provider === 'claude-code' && host === 'linux'
    const bubblewrapReady = () => (deps.bubblewrapExists ?? linuxBubblewrapReady)()
    const readiness = codingAgentReadiness(provider, {
      host,
      installed: deps.agentInstalled?.(provider) ?? true,
      signedIn: (await deps.agentSignedIn?.(provider)) ?? null,
      sandboxReady: seatbeltRequired ? Boolean(deps.openClaudeSandbox) : bubblewrapRequired ? bubblewrapReady() : true,
    })
    if (readiness.state !== 'ready') throw new Error(readiness.message)
    const windowClosed = () => new Error(`The window closed before ${label} started.`)
    if (sender.isDestroyed()) throw windowClosed()
    let cancelled = false
    sender.once('destroyed', () => { cancelled = true })
    watchSender(sender)
    const serverList = deps.runMcpServers?.() ?? { ok: true as const, servers: [...defaultRunMcpServers] }
    if (!serverList.ok) throw new Error(serverList.reason)
    const runKey = key(sender.id, requestId)
    if (runs.has(runKey)) throw new Error(`This ${label} request is already running.`)
    const controller = new AbortController()
    runs.set(runKey, { senderId: sender.id, requestId, controller })
    const releaseRun = () => {
      if (runs.get(runKey)?.controller === controller) dropRun(runKey)
    }
    const stopped = () => cancelled || sender.isDestroyed() || controller.signal.aborted
    const root = await deps.resolveRunRoot(sender.id, request?.vaultRoot)
    if (stopped()) {
      releaseRun()
      throw windowClosed()
    }
    if (!root) {
      releaseRun()
      throw new Error('The chat\'s vault is not open in this window.')
    }

    let env: Record<string, string>
    let sandbox: CodingAgentSandbox | undefined
    let mcp: CodingAgentMcpServer | undefined
    let added: StartedAddedMcpServers | undefined
    let resourcesClosed = false
    const closeResources = async () => {
      if (resourcesClosed) return
      resourcesClosed = true
      sandbox?.close()
      await mcp?.close()
      added?.close()
    }
    try {
      env = await deps.env(provider)
      if (seatbeltRequired && deps.openClaudeSandbox) {
        sandbox = await deps.openClaudeSandbox(env)
      } else if (bubblewrapRequired) {
        sandbox = linuxClaudeSandbox()
      }
    } catch (error) {
      releaseRun()
      await closeResources()
      throw new Error(errorMessageOr(error, `Unable to launch ${label}.`), { cause: error })
    }
    if (stopped()) {
      releaseRun()
      await closeResources()
      throw windowClosed()
    }
    try {
      // Poutine starts the added servers, never the CLI: each is forwarded with the approval dialog at tools/call.
      added = await startAddedMcpServers(serverList.servers, { cwd: root, env, signal: controller.signal, fetch: deps.fetch }, deps.addedServerAuth)
      if (stopped()) {
        releaseRun()
        await closeResources()
        throw windowClosed()
      }
      mcp = await startCodingAgentMcpServer({
        tools: offeredTools(),
        callTool: (name, input, approvalId) => callTool(sender, requestId, root, name, input, approvalId),
        approveWrite: (name, args, signal) => requestApproval(sender, requestId, name, args, signal, label),
        added: added.servers,
        approveTool: async (toolRequest) => {
          if (!deps.approveTool || !runAcceptsCalls(sender.id, requestId) || sender.isDestroyed()) return false
          return deps.approveTool(sender.id, label, toolRequest)
        },
      })
    } catch (error) {
      releaseRun()
      await closeResources()
      throw new Error(errorMessageOr(error, `Unable to launch ${label}.`), { cause: error })
    }
    if (stopped()) {
      releaseRun()
      await closeResources()
      throw windowClosed()
    }

    const sendEvent = (payload: WithoutRequestId<CodingAgentEvent>) => {
      if (!sender.isDestroyed()) sendIpcEvent(sender, 'coding-agent:event', { requestId, ...payload })
    }
    const live = runs.get(runKey)
    if (live?.controller === controller) {
      live.closeResources = closeResources
      live.notifyAbort = () => sendEvent({ kind: 'exit', code: null })
    }
    const gate = { accepted: false }
    const outcome = deps.drive({
      provider,
      prompt,
      runChoice: codingAgentRunChoice(provider, request),
      cwd: root,
      env,
      mcpUrl: mcp.url,
      mcpToken: mcp.token,
      signal: controller.signal,
      onLine: (line) => sendEvent({ kind: 'line', line }),
      host,
      ...(sandbox ? { claudeSandbox: sandbox } : {}),
      mcpServers: serverList.servers,
      includeBrowserHistory: deps.browserHistoryConsent?.() === true,
      approveWrite: (name, args) => requestApproval(sender, requestId, name, args, undefined, label),
    })
    if (stopped()) {
      controller.abort()
      rejectTools(requestId, 'The tool was cancelled.')
      rejectApprovals(requestId)
      releaseRun()
      await closeResources()
      throw windowClosed()
    }
    gate.accepted = true
    void (async () => {
      try {
        await outcome
      } catch (error: unknown) {
        return finish(
          runKey,
          controller,
          gate,
          sender,
          sendEvent,
          closeResources,
          errorMessageOr(error, `${label} failed.`),
        )
      }
      return finish(runKey, controller, gate, sender, sendEvent, closeResources, undefined)
    })()
    return { ok: true }
  }

  function finish(
    runKey: string,
    controller: AbortController,
    gate: { accepted: boolean },
    sender: CodingAgentRunSender,
    sendEvent: (payload: WithoutRequestId<CodingAgentEvent>) => void,
    closeResources: () => Promise<void>,
    error: string | undefined,
  ) {
    const current = runs.get(runKey)
    if (current?.controller === controller) dropRun(runKey)
    const requestId = current?.requestId
    if (requestId) {
      rejectTools(requestId, 'The tool was cancelled.')
      rejectApprovals(requestId)
    }
    void closeResources()
    if (!gate.accepted || sender.isDestroyed()) return
    if (controller.signal.aborted) {
      sendEvent({ kind: 'exit', code: null })
      return
    }
    sendEvent(error ? { kind: 'exit', code: 1, error } : { kind: 'exit', code: 0 })
  }

  function offeredTools() {
    return codingAgentChatToolCatalog({ includeBrowserHistory: deps.browserHistoryConsent?.() === true })
  }

  /** One write's approval. `signal` fires when the agent gave up on the call: the wait ends with no grant
   *  and the window is told to close that dialog, so a late Approve cannot write what the agent was told failed. */
  function requestApproval(sender: CodingAgentRunSender, requestId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal, agent?: string): Promise<string | null> {
    if (!runAcceptsCalls(sender.id, requestId)) return Promise.reject(new Error('The tool was cancelled.'))
    watchSender(sender)
    if (sender.isDestroyed()) return Promise.resolve(null)
    const callId = randomUUID()
    return new Promise((resolve, reject) => {
      approvals.set(callId, {
        senderId: sender.id,
        requestId,
        resolve: (value) => resolve(value || null),
        reject,
      })
      if (sender.isDestroyed()) {
        approvals.delete(callId)
        resolve(null)
        return
      }
      sendIpcEvent(sender, 'coding-agent:approve-write', { requestId, callId, name, input: args, ...(agent ? { agent } : {}) })
      signal?.addEventListener('abort', () => {
        if (!approvals.delete(callId)) return
        resolve(null)
        if (!sender.isDestroyed()) sendIpcEvent(sender, 'coding-agent:approve-write-cancel', { requestId, callId })
      }, { once: true })
    })
  }

  function callTool(sender: CodingAgentRunSender, requestId: string, vaultRoot: string, name: string, input: Record<string, unknown>, approvalId?: string): Promise<string> {
    if (!runAcceptsCalls(sender.id, requestId)) return Promise.reject(new Error('The tool was cancelled.'))
    const names = new Set(offeredTools().map((tool) => tool.name))
    if (!names.has(name)) return Promise.reject(new Error(`Unknown tool: ${name}`))
    if (sender.isDestroyed()) return Promise.reject(new Error('The window closed before the tool finished.'))
    const callId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        tools.delete(callId)
        reject(new Error('The tool timed out.'))
      }, toolTimeoutMs)
      tools.set(callId, { senderId: sender.id, requestId, resolve, reject, timer })
      sendIpcEvent(sender, 'coding-agent:tool', { requestId, callId, name, input, vaultRoot, ...(approvalId ? { approvalId } : {}) })
    })
  }

  return {
    start,
    /** Aborts the sender's own run; another window's request id is not this window's to stop. */
    abort(senderId: number, requestId: unknown): AgentAbortResult {
      return typeof requestId === 'string' && stop(key(senderId, requestId)) ? { ok: true } : { ok: false, reason: 'not-running' }
    },
    /** The owning window's answer to one MCP tool call. */
    completeTool(senderId: number, body: unknown): AgentCallAnswerResult {
      const record = answerRecord<{ requestId?: unknown; callId: string; ok?: unknown; output?: unknown; error?: unknown }>(body)
      const pending = tools.get(record.callId)
      if (!isPendingFor(pending, senderId, record.requestId)) return notPending
      tools.delete(record.callId)
      clearTimeout(pending.timer)
      if (record.ok === true && typeof record.output === 'string') pending.resolve(record.output)
      else pending.reject(new Error(typeof record.error === 'string' && record.error.trim() ? record.error : 'The tool failed.'))
      return { ok: true }
    },
    /** The owning window's answer to one write approval. An error rejects the grant. */
    completeApproval(senderId: number, body: unknown): AgentCallAnswerResult {
      const record = answerRecord<{ requestId?: unknown; callId: string; approvalId?: unknown; error?: unknown }>(body)
      const pending = approvals.get(record.callId)
      if (!isPendingFor(pending, senderId, record.requestId)) return notPending
      approvals.delete(record.callId)
      if (typeof record.error === 'string' && record.error.trim()) pending.reject(new Error(record.error))
      else pending.resolve(typeof record.approvalId === 'string' ? record.approvalId : '')
      return { ok: true }
    },
    killForSender,
    /** App quit: no coding-agent run outlives the app. */
    killAll() {
      for (const runKey of [...runs.keys()]) stop(runKey)
      for (const [callId, pending] of [...approvals]) {
        approvals.delete(callId)
        pending.resolve('')
      }
    },
    runningCount: () => runs.size,
    /**
     * The approval IPC a coding-agent run sends, without starting an agent.
     * The temporary-profile test socket uses this so a live click can approve
     * or deny the real dialog.
     */
    askApproval(sender: CodingAgentRunSender, name: string, args: Record<string, unknown>, requestId: string = randomUUID(), signal?: AbortSignal) {
      return { requestId, result: requestApproval(sender, requestId, name, args, signal) }
    },
    /** The tool IPC that follows an approval, bound to `vaultRoot`. */
    askTool(sender: CodingAgentRunSender, requestId: string, vaultRoot: string, name: string, input: Record<string, unknown>, approvalId?: string) {
      return callTool(sender, requestId, vaultRoot, name, input, approvalId)
    },
  }
}
