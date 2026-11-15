import { vi } from 'vitest'
import * as destructiveConfirm from '../platform/confirmDestructive'
import * as remoteSyncConfig from '../services/remoteSyncConfig'

/**
 * PV6: a chat delete's confirm must come from `chatDeleteConfirmation` (it carries the Remote Sync
 * notice). Spies it to answer a recognisable confirm and the platform confirm to cancel, so a test
 * can assert the delete path asked with exactly that confirm, for its vault.
 */
export function spyChatDeleteConfirm() {
  const remoteConfirm = { title: 'Delete chat', message: 'Remote Sync keeps this chat in the remote history.', confirmTitle: 'Delete', cancelTitle: 'Cancel' }
  const chatConfirm = vi.spyOn(remoteSyncConfig, 'chatDeleteConfirmation').mockResolvedValue(remoteConfirm)
  const platformConfirm = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(false)
  return { remoteConfirm, chatConfirm, platformConfirm }
}
