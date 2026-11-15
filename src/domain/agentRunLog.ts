import type { AgentRunTrigger } from './agentRunCommit'
import { agentRunLogMaxRuns } from './vaultLogRetention'
import { decodeJsonOrThrow, isPartialRecord } from './jsonDecode'
import { markdownTextLines } from './markdownLineEndings'

/**
 * One sandboxed-agent run in the run log (docs/sandboxed-agents-design.md
 * D6). Written by the Electron main process when a run finishes, one JSON
 * line per run in `<vault>/.poutine/agent-runs.jsonl` (device-local, never
 * synced — the run's commit is what syncs), read by the run log in Settings →
 * Sandboxed Agents.
 */
export type AgentRunLogEntry = {
  runId: string
  agentName: string
  trigger: AgentRunTrigger
  routineId?: string
  prompt: string
  startedAt: string
  finishedAt: string
  durationMs: number
  status: 'ok' | 'error' | 'aborted'
  error?: string
  /** The agent's final answer (truncated). */
  result?: string
  /** `provider/model` of every model the run called, in first-use order. */
  models: string[]
  toolCalls: Array<{ name: string; input: string }>
  files: Array<{ status: string; path: string }>
  commit?: { revision: string; shortRevision: string }
  commitError?: string
  /** The run held sync past its limit and was committed as it was. */
  holdTimedOut?: boolean
}

export const agentRunLogRelativePath = '.poutine/agent-runs.jsonl'
export const agentRunLogPromptChars = 4_000
export const agentRunLogResultChars = 4_000
export const agentRunLogToolInputChars = 400
export const agentRunLogMaxToolCalls = 200

/** Parses the JSONL run log, newest first, skipping malformed lines; by default as many runs as the log keeps (PV7).
 *  Each skipped line (a torn last line from a crash mid-append, SD6) is reported to `onSkipped` by its 1-based number. */
export function parseAgentRunLog(text: string, limit = agentRunLogMaxRuns, onSkipped?: (lineNumber: number) => void): AgentRunLogEntry[] {
  const entries: AgentRunLogEntry[] = []
  const lines = markdownTextLines(text)
  for (let index = lines.length - 1; index >= 0 && entries.length < limit; index -= 1) {
    const line = (lines[index] ?? '').trim()
    if (!line) continue
    try {
      const value = decodeJsonOrThrow(line, isPartialRecord<AgentRunLogEntry>)
      if (typeof value.runId === 'string' && typeof value.startedAt === 'string' && Array.isArray(value.toolCalls) && Array.isArray(value.files)) {
        entries.push(value as AgentRunLogEntry)
        continue
      }
    } catch {
      // best-effort: a torn last line from a crash mid-append is skipped
    }
    onSkipped?.(index + 1)
  }
  return entries
}

export function truncateForAgentRunLog(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}
