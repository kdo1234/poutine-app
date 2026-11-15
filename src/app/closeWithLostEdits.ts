import { confirmDestructiveAction } from '../platform/confirmDestructive'
import type { WorkspacePanel } from './types'

/** The question a close asks when edits in the closing tabs cannot be saved (A5). Keep editing is the default. */
export function closeWithLostEditsQuestion(panels: readonly WorkspacePanel[]) {
  const these = panels.length === 1 ? 'This tab has' : `${panels.length} tabs have`
  return {
    title: 'Close without saving?',
    message: `${these} changes that have not been saved: a field needs fixing, or the transcript has not been saved yet. Closing discards them.`,
    confirmTitle: 'Close and discard',
    cancelTitle: 'Keep editing',
  }
}

export function confirmCloseWithLostEdits(panels: readonly WorkspacePanel[]): Promise<boolean> {
  return confirmDestructiveAction(closeWithLostEditsQuestion(panels))
}
