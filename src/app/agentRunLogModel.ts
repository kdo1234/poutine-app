/**
 * View model for sandboxed-agent runs (A2): the run log rows in Settings →
 * Sandboxed Agents, the History label of an agent-run commit, and the text
 * for a revert outcome. Pure; the UI lives in AgentRunLogSettings and
 * GitHistoryPanel, the revert action in src/app/agentRunRevert.ts.
 */
import { formatLocalDate } from '../domain/dateDisplay'
import { formatDuration } from '../domain/appLocale'
import { parseAgentRunCommitSubject, parseAgentRunRevertSubject } from '../domain/agentRunCommit'
import { countLabelWithZero } from '../domain/listCounts'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import type { AgentRunRevertResult } from '../platform/agentPlatformTypes'

/** The sentence for a closed agent-run commit failure (the log stores the code). */
function agentRunCommitFailureMessage(reason: string): string {
  switch (reason) {
    case 'stage-failed': return 'Unable to stage the agent run\'s files.'
    case 'unstage-failed': return 'Unable to stage the agent run\'s deletions.'
    case 'staged-read-failed': return 'Unable to read the staged agent run.'
    case 'commit-failed': return 'Unable to commit the agent run.'
    default: return 'Unable to commit the agent run.'
  }
}

const statusLabels: Record<AgentRunLogEntry['status'], string> = { ok: 'Succeeded', error: 'Failed', aborted: 'Stopped' }
const triggerLabels: Record<AgentRunLogEntry['trigger'], string> = { chat: 'Chat', schedule: 'Scheduled' }

export type AgentRunRowModel = {
  runId: string
  title: string
  pills: string[]
  failed: boolean
  meta: string
  prompt: string
  result: string
  error: string
  commitError: string
  toolCallLines: string[]
  fileLines: string[]
  /** The run's commit, when it wrote anything ("Revert this run"). */
  revision: string | null
}

export function agentRunRowModel(entry: AgentRunLogEntry): AgentRunRowModel {
  const meta = [
    formatLocalDate(entry.startedAt, 'dateTime'),
    formatDuration(entry.durationMs, 1),
    entry.models.join(', '),
    entry.files.length > 0 ? `${entry.files.length} ${entry.files.length === 1 ? 'file' : 'files'} changed` : 'no changes',
    entry.commit ? `commit ${entry.commit.shortRevision}` : '',
  ].filter(Boolean).join(' · ')
  return {
    runId: entry.runId,
    title: entry.agentName,
    pills: [statusLabels[entry.status] ?? entry.status, triggerLabels[entry.trigger] ?? entry.trigger],
    failed: entry.status === 'error',
    meta,
    prompt: entry.prompt,
    result: entry.result ?? '',
    error: entry.error ?? '',
    commitError: entry.commitError ? `The run's changes could not be committed: ${agentRunCommitFailureMessage(entry.commitError)}` : '',
    toolCallLines: entry.toolCalls.map((call) => `${call.name} ${call.input}`),
    fileLines: entry.files.map((file) => `${file.status} ${file.path}`),
    revision: entry.commit?.revision ?? null,
  }
}

/** "Agent run · <agent> · chat|scheduled" for an agent-run commit subject, else null. */
export function agentRunHistoryLabel(subject: string): string | null {
  const run = parseAgentRunCommitSubject(subject)
  if (!run) return null
  return `Agent run · ${run.agentName} · ${run.trigger === 'schedule' ? 'scheduled' : 'chat'}`
}

/** "Undo this revert" for a `revert: agent run` commit in History (FR86), else null. */
export function agentRunRevertUndoLabel(subject: string): string | null {
  return parseAgentRunRevertSubject(subject) ? 'Revert of an agent run' : null
}

/** Up to 12 paths by name, then how many more. */
function confirmList(paths: readonly string[]): string {
  const shown = paths.slice(0, 12).join(', ')
  return paths.length > 12 ? `${shown}, and ${paths.length - 12} more` : shown
}

/**
 * The confirm for "Revert this run" or "Undo this revert" (FR86), from the dry run: who made
 * the commit, how many files it changed, created and deleted, every file by name, and the
 * deletions spelled out. `changes` statuses are what the commit did (A created, M changed,
 * D deleted); the revert does the opposite.
 */
export function agentRunRevertConfirm(probe: Extract<AgentRunRevertResult, { ok: true }>): { title: string; message: string; confirmTitle: string } {
  const changes = probe.changes ?? probe.files.map((path) => ({ path, status: 'M' }))
  const pathsWith = (status: string) => changes.filter((change) => change.status.startsWith(status)).map((change) => change.path)
  const [changed, created, deleted] = [pathsWith('M'), pathsWith('A'), pathsWith('D')]
  const subject = probe.undo ? 'The revert' : 'The agent run'
  const lines = [
    `${subject}${probe.author ? ` by ${probe.author}` : ''} touched ${countLabelWithZero(changes.length, 'file')}: ${changed.length} changed, ${created.length} created, ${deleted.length} deleted.`,
    changed.length > 0 ? `${probe.undo ? 'Back to how the run left them' : 'Back to how they were before the run'}: ${confirmList(changed)}.` : '',
    created.length > 0 ? `Deleted (${probe.undo ? 'the revert brought them back' : 'the run created them'}): ${confirmList(created)}.` : '',
    deleted.length > 0 ? `Brought back (${probe.undo ? 'the revert deleted them' : 'the run deleted them'}): ${confirmList(deleted)}.` : '',
    probe.undo
      ? 'If you edited any of these since, nothing is changed.'
      : 'If you edited any of these since, nothing is changed. You can undo the revert from History.',
  ]
  return {
    title: probe.undo ? 'Undo this revert?' : 'Revert this agent run?',
    message: lines.filter(Boolean).join('\n'),
    confirmTitle: probe.undo ? 'Undo revert' : 'Revert',
  }
}

export function agentRunRevertMessage(result: AgentRunRevertResult): { ok: boolean; message: string } {
  if (result.ok) {
    const count = countLabelWithZero(result.files.length, 'file')
    return result.undo
      ? { ok: true, message: `Revert undone: ${count} back as the run left them.` }
      : { ok: true, message: `Reverted: ${count} restored to before the run. Undo it from History (Undo this revert).` }
  }
  return { ok: false, message: result.reason }
}
