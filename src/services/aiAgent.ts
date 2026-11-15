/**
 * Sandboxed Python agent as a chat provider (Mac/Electron only).
 *
 * The Electron MAIN process runs the Python sidecar
 * (sandbox/poutine_sandbox_agent) per run inside the Seatbelt sandbox on the
 * pinned runtime (electron/sandboxAgentHost.ts), with a scratch dir, no vault
 * path, no network, and the fd-3 bridge for all reads/writes/model calls. The renderer starts a run over the platformApi
 * bridge (`agentStart`), receives stdout lines as bridge events
 * (`onAgentEvent`), and can abort via `agentAbort`.
 *
 * The sidecar deliberately emits the same stream-json shape as the Claude
 * Code CLI (see sandbox/poutine_sandbox_agent/protocol.py), so this module
 * reuses `applyCodingAgentLine` for the line -> AiResponse mapping — tool calls
 * render as the same compact status lines.
 */
import { platformApi } from '../platform/platformApi'
import type { AgentHistoryMessage, AgentStartRequest } from '../platform/agentPlatformTypes'
import { streamAgentEvents } from './agentEventStream'
import { defaultAgentName } from '../domain/agentRunCommit'
import { expiredApprovalsReportNote, nextUnattendedApprovalAt, routineWriteChoice } from '../domain/chatToolApproval'
import { registerRunWritePolicy, takeExpiredApprovals, takeQueuedApprovals } from './chatToolWrite'
import { sandboxAgentVaultRoot } from './agentRunContext'
import type { ChatMessage } from '../domain/types'
import type { AiResponse } from './aiCore'
import { sandboxAgentStartRefusals } from './sandboxAgentProtocol'
import { abortError } from '../domain/errors'
import {
  applyCodingAgentLine,
  createCodingAgentStreamState,
  codingAgentResponse,
} from './codingAgentClient'
import { nowDate } from '../domain/dateKeys'

/** Characters of earlier turns sent with each run (newest kept first). */
const agentHistoryCharBudget = 400_000

/**
 * The agent keeps no session between runs, so every turn carries the chat:
 * the newest user message is the prompt, earlier user/assistant turns are the
 * history (trimmed oldest-first to the budget), system messages the system.
 */
function agentTurnRequest(messages: ChatMessage[]): Pick<AgentStartRequest, 'prompt' | 'system' | 'history'> {
  const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user')
  const prompt = lastUserIndex >= 0 ? messages[lastUserIndex]?.content ?? '' : ''
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content.trim()).filter(Boolean).join('\n\n')
  const earlier = messages.slice(0, Math.max(0, lastUserIndex))
    .filter((message): message is ChatMessage & { role: 'user' | 'assistant' } => (message.role === 'user' || message.role === 'assistant') && Boolean(message.content.trim()))
  const history: AgentHistoryMessage[] = []
  let used = 0
  for (let index = earlier.length - 1; index >= 0; index -= 1) {
    const turn = earlier[index]
    if (!turn) continue
    used += turn.content.length
    if (used > agentHistoryCharBudget) break
    history.unshift({ role: turn.role, content: turn.content })
  }
  return { prompt, ...(system ? { system } : {}), ...(history.length ? { history } : {}) }
}

/** What started a run (A2: commit subject, run log, failure notifications). */
export type SandboxAgentRunOptions = {
  trigger?: 'chat' | 'schedule'
  routineId?: string
  agentName?: string
  /** The writes of this run whose approval dialog expired unanswered (FR91), told once when the run ends. */
  onApprovalsExpired?: (labels: string[]) => void
  /** ask queues unattended writes until 08:00. allow pre-grants them. Chat runs ignore this. */
  writeChoice?: 'queue' | 'allow' | 'deny'
  /** Vault the schedule's queued grants are stored in. The sandbox vault root is the fallback. */
  vaultRoot?: string
  /** A person just approved this run in chat: a write on Ask asks right away (SEC-10), it is not queued until 08:00. */
  approvedInChat?: boolean
  /** Writes this scheduled run queued instead of making (B7), told once when the run ends. */
  onApprovalsQueued?: (labels: readonly string[], runId: string) => void
}

/** A short run id (also the request id): `agentrun_<16 hex>`. */
function newAgentRunId(): string {
  return `agentrun_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
}

/**
 * Streams a sandbox agent run as the standard AiResponse async generator.
 * The agent gets the conversation itself (agentTurnRequest) every turn.
 */
export async function* streamSandboxAgent(
  messages: ChatMessage[],
  signal?: AbortSignal,
  runOptions: SandboxAgentRunOptions = {},
): AsyncGenerator<AiResponse, AiResponse, void> {
  const api = platformApi()
  if (!api?.agentStart || !api.onAgentEvent) {
    throw new Error('The Poutine Agent (Python) is only available in the Mac desktop app.')
  }
  const started = performance.now()
  const requestId = newAgentRunId()
  const choice = routineWriteChoice(runOptions.writeChoice)
  const scheduled = runOptions.trigger === 'schedule'
  // Allow and Deny hold for a chat-approved run too; only Ask turns interactive.
  const unattended = scheduled && !(runOptions.approvedInChat && choice === 'queue')
  const vaultRoot = runOptions.vaultRoot || sandboxAgentVaultRoot() || ''
  registerRunWritePolicy(requestId, {
    origin: {
      source: scheduled ? 'routine' : 'chat',
      runId: requestId,
      ...(scheduled ? { routineName: runOptions.agentName?.trim() || defaultAgentName } : {}),
    },
    choice,
    unattended,
    ...(unattended && vaultRoot ? { vaultRoot } : {}),
    ...(unattended && runOptions.routineId ? { routineId: runOptions.routineId } : {}),
    ...(unattended ? { dueAt: nextUnattendedApprovalAt(nowDate()) } : {}),
  })
  const state = createCodingAgentStreamState()
  const events = streamAgentEvents({
    requestId,
    subscribe: (listener) => api.onAgentEvent!(listener),
    start: async () => {
      const vaultRoot = sandboxAgentVaultRoot()
      const result = await api.agentStart!({
        requestId,
        ...agentTurnRequest(messages),
        ...(vaultRoot ? { vaultRoot } : {}),
        trigger: runOptions.trigger ?? 'chat',
        agentName: runOptions.agentName?.trim() || defaultAgentName,
        ...(runOptions.routineId ? { routineId: runOptions.routineId } : {}),
      })
      return result.ok ? result : { ok: false, reason: sandboxAgentStartRefusals[result.reason] }
    },
    abort: () => { void api.agentAbort?.(requestId) },
    abortError: () => abortError('The sandbox agent run was aborted.'),
    signal,
  })
  let expired: string[] | null = null
  const takeExpired = () => (expired ??= takeExpiredApprovals(requestId))
  try {
    while (true) {
      const next = await events.next()
      if (next.done) {
        const exit = next.value
        if (state.finished && !state.errorMessage) {
          const response = codingAgentResponse(state, started)
          return { ...response, content: response.content + expiredApprovalsReportNote(takeExpired()) }
        }
        if (state.errorMessage) throw new Error(state.errorMessage)
        throw new Error(exit.error?.trim()
          || `The sandbox agent exited unexpectedly (code ${exit.code ?? 'unknown'}).`)
      }
      if (applyCodingAgentLine(state, next.value)) {
        if (state.errorMessage) throw new Error(state.errorMessage)
        yield codingAgentResponse(state, started)
      }
    }
  } finally {
    // A consumer that stops early (return/throw) must not leave the run going (streamAgentEvents).
    // events.return can throw; the run policy is still cleared, and queued labels are still reported.
    try {
      await events.return(undefined as never)
    } finally {
      try {
        const labels = takeExpired()
        if (labels.length > 0) runOptions.onApprovalsExpired?.(labels)
        const queued = takeQueuedApprovals(requestId)
        if (queued.length > 0) runOptions.onApprovalsQueued?.(queued, requestId)
      } finally {
        registerRunWritePolicy(requestId, null)
      }
    }
  }
}

/** Runs the agent to completion (scheduled runs: same powers as chat). */
export async function runSandboxAgent(messages: ChatMessage[], runOptions: SandboxAgentRunOptions = {}, signal?: AbortSignal): Promise<AiResponse> {
  const generator = streamSandboxAgent(messages, signal, runOptions)
  while (true) {
    const next = await generator.next()
    if (next.done) return next.value
  }
}
