import type { PoutineAppCommand } from '../../../src/platform/appCommandTypes'
import { quickEntryCommandFromClipboardReaders, type QuickEntryClipboardReaders } from '../../quickEntryClipboardCommand'

/**
 * Windows Send to Inbox (APP-3, PORT-1). The shortcut and the File menu read the
 * clipboard at that moment and open Quick Entry with its text or image. This does
 * not read another app's selection and does not check a concealed clipboard.
 * An empty clipboard opens nothing.
 */
export const emptyWindowsClipboardMessage = 'No clipboard text or image was available to send to Inbox.'

export type WindowsSendToInboxDeps = {
  clipboard: QuickEntryClipboardReaders
  openQuickEntry(command: PoutineAppCommand): void
}

export async function sendWindowsClipboardToInbox(deps: WindowsSendToInboxDeps): Promise<void> {
  const command = await quickEntryCommandFromClipboardReaders(deps.clipboard, { source: 'windows-clipboard' })
  if (!command.text && !command.imageDataUrl) throw new Error(emptyWindowsClipboardMessage)
  deps.openQuickEntry({ id: 'quickEntry.open', ...command })
}
