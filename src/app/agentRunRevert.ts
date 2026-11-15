import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformApi } from '../platform/platformApi'
import { agentRunRevertConfirm, agentRunRevertMessage } from './agentRunLogModel'
import { errorMessageOr } from '../domain/errors.ts'

/**
 * "Revert this run" (A2) and "Undo this revert" (FR86), shared by History and the run log:
 * a dry run first (main refuses a run this device did not record, FR85), then a confirm that
 * names every file, its count, what happens to it and the author, then the revert itself
 * (conflict-safe: later edits block it instead of being overwritten). Returns the outcome
 * text, or null when cancelled.
 */
export async function revertAgentRunWithConfirmation(vaultRoot: string, revision: string): Promise<{ ok: boolean; message: string } | null> {
  const api = platformApi()
  if (!api?.agentRevertRun || !vaultRoot) return { ok: false, message: 'Reverting agent runs is only available in the Mac app.' }
  try {
    const probe = await api.agentRevertRun(vaultRoot, revision, { dryRun: true })
    if (!probe.ok) return agentRunRevertMessage(probe)
    const confirmed = await confirmDestructiveAction({ ...agentRunRevertConfirm(probe), cancelTitle: 'Cancel' })
    if (!confirmed) return null
    return agentRunRevertMessage(await api.agentRevertRun(vaultRoot, revision))
  } catch (error) {
    return { ok: false, message: errorMessageOr(error, 'Unable to revert the run.') }
  }
}
