import { defaultApprovalScheduler, type ApprovalScheduler } from '../domain/chatToolApproval'
import type { QueuedWriteGrantGroup } from '../domain/queuedWriteGrants'
import { presentQueuedApprovals, resumeQueuedWriteGrants } from '../services/chatToolWrite'
import { nowMs } from '../domain/dateKeys'

const armed = new Map<string, { cancel: () => void }>()

/**
 * Arms the 08:00 dialog for `key`. A second arm does nothing: disposing a scheduler
 * must not cancel the first, and a remount must not open the dialog twice.
 * `dueAt` in the past fires on the next timer turn.
 */
export function armMorningApprovalDialog(key: string, dueAt: number, show: () => void, now = nowMs(), schedule: ApprovalScheduler = defaultApprovalScheduler): void {
  if (!key || armed.has(key)) return
  const timer = schedule(() => {
    armed.delete(key)
    show()
  }, Math.max(0, dueAt - now))
  armed.set(key, timer)
}

/** After a quit, the report file is left as it is. Queued grants are read back and the morning dialog is armed again. */
export async function restoreMorningApprovalDialogs(root: string, show: (group: QueuedWriteGrantGroup) => void, now = nowMs()): Promise<void> {
  if (!root) return
  const groups = await resumeQueuedWriteGrants(root)
  for (const group of groups) {
    armMorningApprovalDialog(`${root}\u0000${group.owner}`, group.dueAt, () => {
      show(group)
      presentQueuedApprovals(group.owner)
    }, now)
  }
}

export function resetMorningApprovalDialogsForTests(): void {
  for (const timer of armed.values()) timer.cancel()
  armed.clear()
}
