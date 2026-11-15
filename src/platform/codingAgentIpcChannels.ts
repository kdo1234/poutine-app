/**
 * coding-agent:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import type { RunMcpServer, RunMcpServerCredentialResult } from '../domain/runMcpServers'
import type { AgentAbortResult, AgentCallAnswerResult, CodingAgentApproveWriteResult, CodingAgentStartRequest, CodingAgentStartResult, CodingAgentToolResult } from './agentPlatformTypes'
import type { CodingAgentModelListResult } from '../domain/codingAgentModels'
import type { CodingAgentSignInStatus } from '../domain/codingAgentSignIn'
import type { CodingAgentProviderId } from './agentPlatformTypes'
import { invoke, v } from './ipcContract'

const signInAgent = v.literals<'claude-code' | 'copilot' | 'codex'>()({ 'claude-code': true, copilot: true, codex: true })

export const codingAgentIpcChannels = {
  // coding
  'coding-agent:start': invoke<CodingAgentStartResult>()(v.shape<CodingAgentStartRequest>()({
    requestId: v.string,
    prompt: v.string,
    vaultRoot: v.string,
    provider: v.optional(v.literals<NonNullable<CodingAgentStartRequest['provider']>>()({ 'claude-code': true, copilot: true, codex: true })),
    model: v.optional(v.string),
    effort: v.optional(v.string),
  })),
  'coding-agent:list-models': invoke<CodingAgentModelListResult>()(v.literals<CodingAgentProviderId>()({ 'claude-code': true, copilot: true, codex: true })),
  'coding-agent:abort': invoke<AgentAbortResult>()(v.string),
  'coding-agent:tool-result': invoke<AgentCallAnswerResult>()(v.shape<CodingAgentToolResult>()({
    requestId: v.string,
    callId: v.string,
    ok: v.boolean,
    output: v.optional(v.string),
    error: v.optional(v.string),
  })),
  'coding-agent:approve-write-result': invoke<AgentCallAnswerResult>()(v.shape<CodingAgentApproveWriteResult>()({
    requestId: v.string,
    callId: v.string,
    approvalId: v.optional(v.string),
    error: v.optional(v.string),
  })),
  'coding-agent:set-mcp-servers': invoke<{ ok: true; servers: RunMcpServer[] } | { ok: false; reason: 'declined' }>()(v.arrayOf(v.union(v.shape<Extract<RunMcpServer[][number], { kind: 'poutine' }>>()({
    kind: v.oneOf('poutine'),
    name: v.oneOf('poutine'),
  }), v.shape<Extract<RunMcpServer[][number], { kind: 'command' }>>()({
    kind: v.oneOf('command'),
    name: v.string,
    command: v.string,
    args: v.arrayOf(v.string),
    trusted: v.boolean,
  }), v.shape<Extract<RunMcpServer[][number], { kind: 'url' }>>()({
    kind: v.oneOf('url'),
    name: v.string,
    url: v.string,
    trusted: v.boolean,
  })))),
  'coding-agent:mcp-server-credentials': invoke<RunMcpServerCredentialResult>()(v.string),
  'coding-agent:save-mcp-server-header': invoke<RunMcpServerCredentialResult>()(v.string, v.string, v.string),
  'coding-agent:sign-in-mcp-server': invoke<RunMcpServerCredentialResult>()(v.string, v.optional(v.string)),
  'coding-agent:forget-mcp-server-credentials': invoke<RunMcpServerCredentialResult>()(v.string),
  // sign-in (electron/codingAgentSignIn.ts): a token or code goes in, states and login names come out, never a token
  'coding-agent:sign-in-status': invoke<CodingAgentSignInStatus[]>()(),
  'coding-agent:sign-in': invoke<{ ok: true; next: 'code' | 'done' }>()(signInAgent),
  'coding-agent:sign-in-code': invoke<{ ok: true }>()(v.string),
  'coding-agent:cancel-sign-in': invoke<{ ok: true }>()(),
  'coding-agent:save-sign-in-token': invoke<{ ok: true } | { ok: false; reason: 'declined' }>()(v.literals<'claude-code' | 'copilot'>()({ 'claude-code': true, copilot: true }), v.string),
  'coding-agent:sign-out': invoke<{ ok: true } | { ok: false; reason: 'declined' }>()(signInAgent),
} as const
