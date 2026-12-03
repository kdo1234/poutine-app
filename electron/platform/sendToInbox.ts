import { sendSelectionToInbox, type SendToInboxDeps } from '../macSendToInbox'
import { featureOwner } from './owner'
import { sendWindowsClipboardToInbox } from './win32/sendToInbox'
import { sendLinuxClipboardToInbox } from './linux/sendToInbox'

/**
 * Send to Inbox (APP-3, PORT-1). Windows and Linux read the clipboard. The Mac
 * owner captures the frontmost app's selection and refuses every other platform.
 */
export async function sendToInboxFor(deps: SendToInboxDeps): Promise<void> {
  const clipboard = featureOwner(deps.platform, { win32: sendWindowsClipboardToInbox, linux: sendLinuxClipboardToInbox })
  if (clipboard) return clipboard({ clipboard: deps.clipboard, openQuickEntry: deps.openQuickEntry })
  return sendSelectionToInbox(deps)
}
