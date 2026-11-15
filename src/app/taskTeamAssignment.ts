import { claimTeamTask } from '../domain/teams'
import type { TaskEditorDraft } from './types'

/** Draft patch for Claim: the current user joins the assignees while the
 *  owning team stays (src/domain/teams.ts). Null when there is nothing to
 *  claim — no owning team, no current user, or already an assignee. */
export function taskClaimDraftPatch(draft: TaskEditorDraft, currentUserId: string): Pick<TaskEditorDraft, 'assignees'> | null {
  if (!currentUserId || !draft.assigneeTeams?.length) return null
  const claimed = claimTeamTask(draft, currentUserId)
  return claimed === draft ? null : { assignees: claimed.assignees }
}
