import type { AppNoticeInput } from '../domain/appNotices'
import { routineApprovalExpiredNotice, routineRunFailedNotice, routineRunNoticeKey } from '../domain/appNotices'
import { countLabelWithZero } from '../domain/listCounts'
import type { NotificationKind } from '../domain/notificationContent'
import type { PoutineAppCommand } from '../platform/appCommandTypes'
import type { RoutineTickResult, RoutineTickRun } from '../services/routineService'
import { publishAppNotice, resolveAppNotice } from './appNoticeStore'

/** The renderer's system-notification poster (useNotifications' showCompletionNotification: the setting and the lock's generic copy apply). */
export type RoutineRunNotify = (kind: NotificationKind, title: string, body: string, command?: PoutineAppCommand) => void

/** A routine outcome the user hears of. A skipped slot or an offline skip is not one: it is recorded as a skipped report and tells nothing. */
export type RoutineOutcome =
  | { kind: 'finished'; root: string; run: RoutineTickRun; opensReports: boolean }
  | { kind: 'failed'; root: string; run: RoutineTickRun; opensReports: boolean }
  | { kind: 'approvals-expired'; root: string; run: { routineId: string; routineName: string }; labels: readonly string[] }
  | { kind: 'approvals-waiting'; run: { routineName: string }; labels: readonly string[] }

export type RoutineOutcomeTelling = {
  notice?: AppNoticeInput
  /** A notice key to resolve (a finished run clears the routine's failure notice). */
  resolve?: string
  os?: { kind: NotificationKind; title: string; body: string; command?: PoutineAppCommand }
}

/**
 * NC-7: the one gate for a routine outcome: the in-app notice and whether an OS notification is posted.
 * A finished run posts "Routine finished" and resolves the routine's failure notice; a failed one shows
 * that notice in the error tray and posts "Routine failed" (a sandbox agent's failure is posted by main's
 * run recorder already, as agent-run-failed; one that failed before its agent started is posted here). A
 * click opens the report when `opensReports` (the vault is the window's main vault). Approvals that expired
 * show a notice only; approvals waiting post a system notification only.
 */
function decideRoutineOutcome(outcome: RoutineOutcome): RoutineOutcomeTelling {
  switch (outcome.kind) {
    case 'finished': {
      const { run } = outcome
      return { resolve: routineRunNoticeKey(outcome.root, run.routineId), os: { kind: 'routine-finished', title: `Routine finished: ${run.routineName}`, body: 'Its report is ready.', command: openReportCommand(outcome) } }
    }
    case 'failed': {
      const { run } = outcome
      const posts = run.actionType !== 'sandbox' || run.agentNotStarted
      return {
        notice: routineRunFailedNotice(outcome.root, run, outcome.opensReports),
        ...(posts ? { os: { kind: 'routine-failed' as const, title: `Routine failed: ${run.routineName}`, body: run.reportId ? 'Its report says why.' : "Its report couldn't be saved.", command: openReportCommand(outcome) } } : {}),
      }
    }
    case 'approvals-expired':
      return { notice: routineApprovalExpiredNotice(outcome.root, outcome.run, outcome.labels) }
    case 'approvals-waiting':
      if (outcome.labels.length === 0) return {}
      return { os: { kind: 'routine-approvals-waiting', title: 'Approvals waiting', body: `${countLabelWithZero(outcome.labels.length, 'write')} from "${outcome.run.routineName}" wait until 8:00 AM: ${outcome.labels.join('; ')}` } }
  }
}

function openReportCommand(outcome: { run: RoutineTickRun; opensReports: boolean }): PoutineAppCommand | undefined {
  return outcome.opensReports && outcome.run.reportId ? { id: 'open.object', objectId: outcome.run.reportId } : undefined
}

/** Applies the decision: publishes the notice, resolves the key, posts the OS notification through the notify owner. */
export function tellOutcome(outcome: RoutineOutcome, notify: RoutineRunNotify) {
  const telling = decideRoutineOutcome(outcome)
  if (telling.resolve) resolveAppNotice(telling.resolve)
  if (telling.notice) publishAppNotice(telling.notice)
  if (telling.os) notify(telling.os.kind, telling.os.title, telling.os.body, telling.os.command)
}

/** F7/SJ9: tells the user about each unattended run a tick of `root`'s routine made. */
export function tellRoutineTickResult(root: string, result: RoutineTickResult, notify: RoutineRunNotify, opensReports: boolean) {
  for (const run of result.runs) {
    if (run.needsApproval) continue
    // A retry of the report write is the same failed run: told once, not once per attempt.
    if (run.failed && run.retry) continue
    tellOutcome({ kind: run.failed ? 'failed' : 'finished', root, run, opensReports }, notify)
  }
}
