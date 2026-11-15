/**
 * TypeScript mirror of the sandbox agent wire protocol.
 *
 * CANONICAL SOURCE: sandbox/poutine_sandbox_agent/protocol.py (framing and
 * events) and shared/contracts/sandbox-agent-tools.json (the tool and method
 * allowlist, read by both sides). Two channels:
 *
 * 1. Sidecar stdout events: newline-delimited JSON in the same stream-json
 *    shape the coding-agent providers emit, so `applyCodingAgentLine`
 *    (src/services/codingAgentClient.ts) parses agent output unchanged. No separate
 *    TS types are needed for that channel.
 * 2. Bridge frames (sidecar <-> Electron main over the socket inherited on fd 3),
 *    typed and framed here. The broker (electron/sandboxBroker.ts) parses
 *    requests and the renderer bridge (src/services/sandboxBridge.ts) serves
 *    them.
 */

import {
  sandboxBridgeToolNames,
  sandboxInternalBridgeMethods,
  type SandboxToolDefinition,
} from './sandboxAgentTools'
import type { AgentStartResult } from '../platform/agentPlatformTypes'

export const SANDBOX_PROTOCOL_VERSION = 3

/** What a run that did not start says, by `agent:start`'s closed reason. */
export const sandboxAgentStartRefusals = {
  'runtime-missing': 'The Python runtime for agents is not installed yet. Install it in Settings → Components.',
  'window-closed': 'The window closed before the agent run started.',
} as const satisfies Record<Extract<AgentStartResult, { ok: false }>['reason'], string>

/**
 * Every method the bridge accepts, derived from the shared tool manifest
 * (shared/contracts/sandbox-agent-tools.json): the bridge-served tools plus
 * the internal run_model / emit_progress. Sidecar-only tools (run_python)
 * are deliberately absent — the app never executes them.
 */
export const sandboxBridgeMethods: readonly string[] = [...sandboxBridgeToolNames, ...sandboxInternalBridgeMethods]

const sandboxBridgeMethodSet = new Set(sandboxBridgeMethods)

export function isSandboxBridgeMethod(value: unknown): value is string {
  return typeof value === 'string' && sandboxBridgeMethodSet.has(value)
}

export type SandboxBridgeRequestFrame = {
  id: number
  token: string
  method: string
  params: Record<string, unknown>
}

type SandboxBridgeFailureReason = 'auth' | 'unknown-method' | 'invalid' | 'quota' | 'unavailable' | 'aborted' | 'internal'

export type SandboxBridgeResponseFrame =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; reason: SandboxBridgeFailureReason; message: string }

/** Parses one socket line into a request frame; null for malformed lines. */
export function parseSandboxBridgeRequestLine(line: string): SandboxBridgeRequestFrame | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return null
  let json: unknown
  try {
    json = JSON.parse(trimmed)
  } catch {
    // best-effort: a line that is not JSON is not a protocol message
    return null
  }
  if (!json || typeof json !== 'object') return null
  const frame = json as Record<string, unknown>
  if (typeof frame.id !== 'number' || !Number.isInteger(frame.id)) return null
  if (typeof frame.token !== 'string' || typeof frame.method !== 'string') return null
  const params = frame.params && typeof frame.params === 'object' && !Array.isArray(frame.params)
    ? (frame.params as Record<string, unknown>)
    : {}
  return { id: frame.id, token: frame.token, method: frame.method, params }
}

/** One newline-terminated JSON response line. */
export function encodeSandboxBridgeResponse(frame: SandboxBridgeResponseFrame): string {
  return `${JSON.stringify(frame)}\n`
}

// --- run_model proxy shapes --------------------------------------------------

export type SandboxRunModelToolCall = { id: string; name: string; input: Record<string, unknown> }

export type SandboxRunModelMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: SandboxRunModelToolCall[]
  toolCallId?: string
  toolName?: string
}

export type SandboxRunModelToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type SandboxRunModelParams = {
  messages: SandboxRunModelMessage[]
  tools?: SandboxRunModelToolDefinition[]
  model?: { provider?: string; model?: string }
}

export type SandboxRunModelResult = {
  text: string
  toolCalls: SandboxRunModelToolCall[]
  usage: { inputTokens: number; outputTokens: number }
}

// --- task spec (broker -> sidecar stdin) --------------------------------------

export type SandboxTaskSpec = {
  /** SANDBOX_PROTOCOL_VERSION; the sidecar refuses a mismatch. */
  protocolVersion: number
  /** The per-file source cap (maxSourceBytes in shared/contracts/limits.json); the sidecar holds no copy. */
  maxSourceBytes: number
  prompt: string
  system?: string
  model?: { provider?: string; model?: string }
  sessionId?: string
  /** Earlier chat turns, oldest first (multi-turn context). */
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  /** The model-visible tools for this run, from the shared manifest. */
  tools?: readonly SandboxToolDefinition[]
}
