import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import type { MacSelection } from './macSelectionCapture'
import { quickEntryCommandFromClipboardReaders, type QuickEntryClipboardReaders } from './quickEntryClipboardCommand'

/**
 * "Poutine: Send to Inbox" (the Mac global shortcut Cmd-Opt-Shift-Space, APP-3): the selection
 * of the app the user is in (`captureMacSelection`: its Accessibility selected text, or else a
 * Cmd-C with the pasteboard restored) opens Quick Entry with it. macOS only (PORT-1): elsewhere
 * nothing is captured. A failure rejects with the text the user reads (R14).
 */

export type SendToInboxDeps = {
  platform: NodeJS.Platform
  /** The frontmost app's selection, or null when there is none (`captureMacSelection`). */
  captureSelection(): Promise<MacSelection | null>
  clipboard: QuickEntryClipboardReaders
  /** Opens Quick Entry in a Poutine window with the command's text or image. */
  openQuickEntry(command: PoutineAppCommand): void
}

export async function sendSelectionToInbox(deps: SendToInboxDeps): Promise<void> {
  if (deps.platform !== 'darwin') throw new Error('Send to Inbox is available on the Mac.')
  const selection = await deps.captureSelection()
  if (!selection) throw new Error('No selected text or image was available to send to Inbox.')
  deps.openQuickEntry({
    id: 'quickEntry.open',
    ...await quickEntryCommandFromClipboardReaders(deps.clipboard, { text: selection.text ?? '', imageDataUrl: selection.imageDataUrl, source: 'mac-selection' }),
  })
}
