import { incompleteInstallCopy } from '../src/domain/errorText/ipc'
import { poutineElectronLogger } from './logger'

/**
 * A bundled helper binary that is not where this build looks for it (CW4). The person reads
 * "This copy of Poutine is incomplete. Reinstall Poutine."; which helper and where it was looked
 * for go only to the log (a developer build makes it with its package script).
 */
export function missingHelperMessage(helper: string, path: string): string {
  poutineElectronLogger.warn('helper.missing', { helper, path })
  return incompleteInstallCopy
}
