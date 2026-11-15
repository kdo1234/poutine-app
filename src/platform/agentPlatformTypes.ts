/** Provider relay, coding agent CLI and sandboxed agent runtime types the platform API passes. Split out of platformApi.ts: import these types from here, never through a re-export. */

// Claude Code CLI bridge (Electron/Mac only). The main process spawns
// `claude -p` in the asking chat's vault (one this window has mounted) and
// streams stdout lines back per request id; the renderer maps them in
// services/codingAgentClient.ts.
export type ProviderRelayRequest = {
  requestId: string
  provider: 'anthropic' | 'openai' | 'azure' | 'openaiCompatible'
  url: string
  method: 'POST' | 'GET'
  headers?: Record<string, string>
  body?: string
}

export type ProviderRelayHead =
  | { ok: true; status: number; statusText: string; headers: Record<string, string> }
  | { ok: false; code: 'blocked' | 'invalid' | 'missing-key' | 'key-unavailable' | 'connection'; error: string }

/**
 * A request to a model server on this Mac that needs no key: Ollama (the configured base URL) or the
 * bundled mlx_lm.server (a server main has leased). Main sends it (electron/localModelRelay.ts); the
 * answer streams back as `ProviderRelayEvent`s on the `ai:localModelEvent` channel.
 */
export type LocalModelRequest = {
  requestId: string
  server: 'ollama' | 'mlx'
  url: string
  method: 'GET' | 'POST' | 'DELETE'
  headers?: Record<string, string>
  body?: string
}

export type ProviderRelayEvent =
  | { requestId: string; type: 'chunk'; chunk: Uint8Array }
  | { requestId: string; type: 'end' }
  | { requestId: string; type: 'error'; error: string; aborted?: boolean }

export type CodingAgentProviderId = 'claude-code' | 'copilot' | 'codex'

export type CodingAgentStartRequest = {
  requestId: string
  prompt: string
  /** The chat's vault root: the agent runs there, and main refuses a vault this window has not mounted. */
  vaultRoot: string
  /** Omitted on the wire means Claude Code. Every turn carries the whole conversation in `prompt`. */
  provider?: CodingAgentProviderId
  /** The agent's model id; omitted or '' is the agent's default. Main checks it (src/domain/codingAgentModels.ts). */
  model?: string
  /** The thinking level; omitted or '' is the model's default. */
  effort?: string
}

export type CodingAgentToolRequest = {
  requestId: string
  callId: string
  name: string
  input: Record<string, unknown>
  /** Vault root the run was started in. A switched window refuses the call. */
  vaultRoot?: string
  /** Grant from the approval dialog. The handler consumes this id and no other. */
  approvalId?: string
}

export type CodingAgentToolResult = {
  requestId: string
  callId: string
  ok: boolean
  output?: string
  error?: string
}

export type CodingAgentApproveWriteRequest = {
  requestId: string
  callId: string
  name: string
  input: Record<string, unknown>
  /** The asking agent's name ("Claude Code"), which the approval dialog shows. */
  agent?: string
}

/** Main withdraws one approval request: the agent gave up on the call, so its dialog closes unanswered. */
export type CodingAgentApproveWriteCancel = {
  requestId: string
  callId: string
}

export type CodingAgentApproveWriteResult = {
  requestId: string
  callId: string
  approvalId?: string
  error?: string
}
/** A start that fails rejects with the text the chat shows (R14). */
export type CodingAgentStartResult = { ok: true }
export type CodingAgentEvent =
  | { requestId: string; kind: 'line'; line: string }
  | { requestId: string; kind: 'exit'; code: number | null; error?: string }

// Sandboxed Python agent bridge (Electron/Mac only;
// docs/sandboxed-agents-design.md). The main process runs the sidecar per run
// through PoutineSandboxHelper on the pinned Python runtime (no network, no
// files outside a scratch dir, empty env); stdout stream-json lines come back
// per request id and are mapped in services/aiAgent.ts. Bridge tool calls from
// the sidecar are routed main -> renderer as AgentBridgeRequest envelopes and
// answered via agentBridgeRespond (the SQLite read model and provider clients
// live in the renderer). `agent:bridge-cancel` tells the renderer a run ended
// so its in-flight model calls abort.
export type AgentHistoryMessage = { role: 'user' | 'assistant'; content: string }
export type AgentStartRequest = {
  requestId: string
  prompt: string
  system?: string
  model?: { provider?: string; model?: string }
  /** Label for the event stream (session_id). */
  sessionId?: string
  /** Earlier turns of the chat (oldest first), so follow-ups keep context. */
  history?: AgentHistoryMessage[]
  /** Hard wall-clock limit for the run; broker default applies when omitted. */
  timeoutMs?: number
  /** The vault this run writes to: its writes become one commit there and it
   *  gets a run-log entry (A2). Validated by main as a trusted vault root. */
  vaultRoot?: string
  /** What started the run (default chat). Scheduled runs notify on failure. */
  trigger?: 'chat' | 'schedule'
  routineId?: string
  /** Shown in the commit subject and run log (default "Poutine Agent"). */
  agentName?: string
}
/** Claim vault-relative paths for a run before writing them (A2). */
export type AgentClaimPathsRequest = { requestId: string; paths: string[] }
/** A claim after the run ended (a race with its cancel or timeout) is refused; any other failure throws. */
export type AgentClaimPathsResult = { ok: true } | { ok: false; reason: 'run-ended' }
/** An abort of a run that already ended, or never ran in this window, has nothing to stop. */
export type AgentAbortResult = { ok: true } | { ok: false; reason: 'not-running' }
/** A window's answer to a tool call or write approval that is no longer waiting (it timed out, the run ended, or another window owns it). */
export type AgentCallAnswerResult = { ok: true } | { ok: false; reason: 'not-pending' }
export type AgentRunRevertResult =
  | {
    ok: true
    revision: string
    runId: string
    files: string[]
    /** The commit undone was a revert of the run (its undo, FR86). */
    undo?: boolean
    /** dryRun: the commit's author. */
    author?: string
    /** dryRun: each file and what the commit did to it (A created, M changed, D deleted). */
    changes?: Array<{ path: string; status: string }>
  }
  | { ok: false; code: 'not-agent-run' | 'not-recorded' | 'already-reverted' | 'conflict' | 'git' | 'busy'; reason: string; conflicts?: string[] }
/** A start the agent cannot make (a bad request, a missing helper, a launch that failed) rejects with its cause. */
export type AgentStartResult =
  | { ok: true }
  | { ok: false; reason: 'runtime-missing' | 'window-closed' }
/** Whether sandboxed agents can run; Settings -> Components installs and removes the runtime. */
export type AgentRuntimeStatus = {
  state: 'unsupported' | 'not-installed' | 'installed'
  pythonVersion: string
  /** `name==version` for every preinstalled package. */
  packages: string[]
  /** The signed sandbox helper is present (packaged app / built in dev). */
  helperAvailable: boolean
}
export type AgentEvent =
  | { requestId: string; kind: 'line'; line: string }
  | { requestId: string; kind: 'exit'; code: number | null; error?: string }
export type AgentBridgeRequest = {
  requestId: string
  callId: number
  method: string
  params: Record<string, unknown>
}
export type AgentBridgeResponse = {
  requestId: string
  callId: number
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string }
}
