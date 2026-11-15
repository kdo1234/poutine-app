import { compareCodePoints } from './compareCodePoints'
import { markdownTextLines } from './markdownLineEndings'

/**
 * The commit that records one sandboxed-agent run (docs/sandboxed-agents-design.md
 * D6). Every run's vault writes become ONE commit whose subject names the
 * agent, the run id and the trigger, so History can offer "Revert this run"
 * and a revert can find the run again. Written in the Electron main process
 * (electron/agentRunGit.ts), parsed in the renderer (History, run log).
 *
 *   agent: <agent name> · run <run id> · <chat|schedule>
 *
 *   Poutine-Agent: <agent name>
 *   Poutine-Agent-Run: <run id>
 *   Poutine-Agent-Trigger: <chat|schedule>
 *   Poutine-Agent-Schedule: <schedule id>        (scheduled runs only)
 *   Poutine-Agent-Base: <revision|none> <path>   (one per path the run wrote)
 *
 * The base lines record, for every path the run claimed, the commit it was at
 * just before the run first wrote it. A LAN sync can commit some of a run's
 * files mid-run under its own commit; the run commit's tree still holds the
 * run's final content, so revert restores each path from its base rather than
 * from the run commit's parent.
 *
 * A revert is `revert: agent run <run id>` with `Reverts: <revision>`; undoing
 * that revert is `restore: agent run <run id>` with `Undoes: <revert revision>`
 * (neither parses as a run, so neither offers "Revert this run").
 */
export type AgentRunTrigger = 'chat' | 'schedule'

export const defaultAgentName = 'Poutine Agent'

export type AgentRunCommitMeta = {
  agentName: string
  runId: string
  trigger: AgentRunTrigger
  routineId?: string
}

const runIdPattern = /^[A-Za-z0-9_-]{4,80}$/
const subjectPattern = /^agent: (.+) · run ([A-Za-z0-9_-]{4,80}) · (chat|schedule)$/
const revertSubjectPattern = /^revert: agent run ([A-Za-z0-9_-]{4,80})$/

export function isAgentRunId(value: unknown): value is string {
  return typeof value === 'string' && runIdPattern.test(value)
}

/** One line, no separators that would break parsing, bounded length. */
export function sanitizeAgentName(name: string | undefined): string {
  const clean = (name ?? '').replace(/[\r\n\t·]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return clean || defaultAgentName
}

function agentRunCommitSubject(meta: AgentRunCommitMeta): string {
  return `agent: ${sanitizeAgentName(meta.agentName)} · run ${meta.runId} · ${meta.trigger}`
}

/** A vault path (file or folder) the run claimed and the commit it was at before the run's first write. */
export type AgentRunClaim = { path: string; base: string | null }

/**
 * File → the git blob the agent's own last write to it left (null: it deleted the file), recorded
 * from the write job itself; files inside a claimed folder have their own entries. A user edit
 * made to the file during the run is in the run commit too, and a revert must not drop it (FR87).
 */
export type AgentRunWrites = ReadonlyMap<string, string | null>

/** Full message: subject, blank line, trailers. */
export function agentRunCommitMessage(meta: AgentRunCommitMeta, claims: readonly AgentRunClaim[] = [], writes: AgentRunWrites = new Map()): string {
  const trailers = [
    `Poutine-Agent: ${sanitizeAgentName(meta.agentName)}`,
    `Poutine-Agent-Run: ${meta.runId}`,
    `Poutine-Agent-Trigger: ${meta.trigger}`,
    ...(meta.routineId && isAgentRunId(meta.routineId) ? [`Poutine-Agent-Schedule: ${meta.routineId}`] : []),
    ...claims.map((claim) => `Poutine-Agent-Base: ${claim.base ?? 'none'} ${claim.path}`),
    ...[...writes].sort(([left], [right]) => compareCodePoints(left, right)).map(([path, blob]) => `Poutine-Agent-Wrote: ${blob ?? 'none'} ${path}`),
  ]
  return `${agentRunCommitSubject(meta)}\n\n${trailers.join('\n')}\n`
}

/** The per-path bases and the agent's own written blobs recorded in a run commit's body (empty for none). */
export function parseAgentRunTrailers(body: string): { claims: AgentRunClaim[]; writes: Map<string, string | null> } {
  const claims: AgentRunClaim[] = []
  const writes = new Map<string, string | null>()
  for (const line of markdownTextLines(body)) {
    const match = /^Poutine-Agent-(Base|Wrote): ([a-f0-9]{7,64}|none) (.+)$/i.exec(line.trim())
    if (!match) continue
    const [, kind = '', blobText = '', path = ''] = match
    const blob = blobText === 'none' ? null : blobText
    if (kind.toLowerCase() === 'wrote') writes.set(path, blob)
    else claims.push({ base: blob, path })
  }
  return { claims, writes }
}

export function parseAgentRunCommitSubject(subject: string): { agentName: string; runId: string; trigger: AgentRunTrigger } | null {
  const match = subjectPattern.exec(subject.trim())
  if (!match) return null
  const [, agentName = '', runId = '', trigger = ''] = match
  return { agentName, runId, trigger: trigger as AgentRunTrigger }
}

export function agentRunRevertCommitMessage(runId: string, revision: string): string {
  return `revert: agent run ${runId}\n\nReverts: ${revision}\n`
}

export function parseAgentRunRevertSubject(subject: string): { runId: string } | null {
  const match = revertSubjectPattern.exec(subject.trim())
  return match ? { runId: match[1] ?? '' } : null
}

/** The run commit a revert commit's body names (`Reverts: <revision>`), or ''. */
export function parseAgentRunRevertTarget(body: string): string {
  return /^Reverts: ([a-f0-9]{40})$/im.exec(body)?.[1] ?? ''
}

/** Undoing a revert (FR86): the files the revert changed go back as they were before it. */
export function agentRunRevertUndoCommitMessage(runId: string, revertRevision: string): string {
  return `restore: agent run ${runId}\n\nUndoes: ${revertRevision}\n`
}
