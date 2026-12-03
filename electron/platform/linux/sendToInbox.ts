import type { PoutineAppCommand } from '../../../src/platform/appCommandTypes'
import { quickEntryCommandFromClipboardReaders, type QuickEntryClipboardReaders } from '../../quickEntryClipboardCommand'

/**
 * Linux Send to Inbox (APP-3, PORT-1). The shortcut reads the clipboard at that
 * moment and opens Quick Entry. It does not read another app's selection.
 * An empty clipboard opens nothing.
 */
export const emptyLinuxClipboardMessage = 'No clipboard text or image was available to send to Inbox.'

export type LinuxSendToInboxDeps = {
  clipboard: QuickEntryClipboardReaders
  openQuickEntry(command: PoutineAppCommand): void
}

export async function sendLinuxClipboardToInbox(deps: LinuxSendToInboxDeps): Promise<void> {
  const command = await quickEntryCommandFromClipboardReaders(deps.clipboard, { source: 'linux-clipboard' })
  if (!command.text && !command.imageDataUrl) throw new Error(emptyLinuxClipboardMessage)
  deps.openQuickEntry({ id: 'quickEntry.open', ...command })
}
