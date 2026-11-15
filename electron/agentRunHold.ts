/**
 * The agent-run sync hold (contract: shared/contracts/agent-run-hold/cases.json).
 * While a sandboxed-agent run holds files in a vault, main keeps
 * `.git/poutine-agent-run-hold.json` listing the run with an expiry. The LAN /
 * remote sync helper refuses to commit or merge the working tree while any
 * listed run is unexpired (PoutineGitCore AgentRunHold.swift), so no sync
 * commit contains a run's files and no merge checkout overwrites them; the
 * run's own commit lands first, then main removes the run and sync resumes.
 */
import { agentRunHoldIsActive, agentRunHoldRelativePath } from './agentRunHoldRule.generated.ts'

export { agentRunHoldRelativePath }

/**
 * One run in the hold. Only runId + expiresAt matter to the helper; the rest lets
 * main account for a run whose process died without releasing it (a kill -9 or
 * crash: see createAgentRunServices().recoverAbandonedRuns).
 */
export type AgentRunHoldEntry = {
  runId: string
  expiresAt: string
  agentName?: string
  trigger?: 'chat' | 'schedule'
  routineId?: string
  startedAt?: string
  /** Why the run was stopped (e.g. "app quit"): the next launch's recovery logs it as aborted with it. */
  abortReason?: string
}

export function agentRunHoldFileText(runs: readonly AgentRunHoldEntry[]): string {
  return `${JSON.stringify({
    version: 1,
    runs: runs.map(({ runId, expiresAt, agentName, trigger, routineId, startedAt, abortReason }) => ({
      runId,
      expiresAt,
      ...(agentName ? { agentName } : {}),
      ...(trigger ? { trigger } : {}),
      ...(routineId ? { routineId } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(abortReason ? { abortReason } : {}),
    })),
  })}\n`
}

/** The runs listed in a hold file (malformed text or entries are skipped). */
export function parseAgentRunHoldFile(text: string): AgentRunHoldEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // best-effort: malformed hold text lists no runs
    return []
  }
  const runs = (parsed as { runs?: unknown } | null)?.runs
  if (!Array.isArray(runs)) return []
  const entries: AgentRunHoldEntry[] = []
  for (const run of runs as Array<Record<string, unknown> | null>) {
    if (!run || typeof run.runId !== 'string' || typeof run.expiresAt !== 'string') continue
    entries.push({
      runId: run.runId,
      expiresAt: run.expiresAt,
      ...(typeof run.agentName === 'string' ? { agentName: run.agentName } : {}),
      ...(run.trigger === 'chat' || run.trigger === 'schedule' ? { trigger: run.trigger } : {}),
      ...(typeof run.routineId === 'string' ? { routineId: run.routineId } : {}),
      ...(typeof run.startedAt === 'string' ? { startedAt: run.startedAt } : {}),
      ...(typeof run.abortReason === 'string' && run.abortReason ? { abortReason: run.abortReason } : {}),
    })
  }
  return entries
}

/** True when the hold file lists a run whose expiry is after `now`. */
export function agentRunHoldActive(text: string, now: Date): boolean {
  return agentRunHoldIsActive(text, now.getTime())
}
